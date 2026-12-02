using System.Net.Http.Headers;
using System.Text.Json;

namespace Fyrd.Core.CloudSessions;

/// <summary>
/// A file held by claude.ai after an upload. <see cref="Id"/> is the <c>file_uuid</c> the upload returned; a user event
/// refers to the file by it (see <see cref="ICloudSessions.SendWithFilesAsync"/>).
/// </summary>
public sealed record UploadedFile(string Id, string Filename, string MimeType, long SizeBytes, bool IsImage);

/// <summary>Uploads owner-attached files to claude.ai; implemented by <see cref="ClaudeWebUploads"/>.</summary>
public interface IFiles
{
    Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default);
}

/// <summary>
/// An attachment could not be uploaded, or the message that carries it was not accepted. The text is written for the
/// owner and is shown as is; the file was not silently dropped and there is no other route for it.
/// </summary>
public sealed class AttachmentException(string message) : Exception(message);

/// <summary>
/// How Fyrd authenticates to the claude.ai web upload endpoint. This is the one place that decides it.
/// <list type="bullet">
/// <item><see cref="Mode"/> <c>Bearer</c> (the default): the OAuth access token Claude Code keeps in
/// <c>~/.claude/.credentials.json</c>, as <c>Authorization: Bearer</c>. <b>UNVERIFIED:</b> the endpoint is undocumented and
/// was only observed with a browser's claude.ai cookies (docs/reference/cloud-session-web-api.md); it may refuse the token.</item>
/// <item><c>Cookie</c>: a claude.ai session cookie header the owner supplies, which is what the observed capture used.
/// Set <c>FYRD_CLAUDE_WEB_AUTH=cookie</c> and <c>FYRD_CLAUDE_WEB_COOKIE</c> to the cookie header value. Fyrd never reads
/// a browser's cookies itself, and never logs or stores this value.</item>
/// </list>
/// </summary>
public sealed class WebUploadAuth(WebUploadAuthMode mode = WebUploadAuthMode.Bearer, string? cookie = null)
{
    public const string ModeVariable = "FYRD_CLAUDE_WEB_AUTH";
    public const string CookieVariable = "FYRD_CLAUDE_WEB_COOKIE";

    public WebUploadAuthMode Mode { get; } = mode;

    public static WebUploadAuth FromEnvironment(Func<string, string?>? get = null)
    {
        get ??= Environment.GetEnvironmentVariable;
        var mode = get(ModeVariable)?.Trim();
        if (string.IsNullOrEmpty(mode) || mode.Equals("bearer", StringComparison.OrdinalIgnoreCase)) return new WebUploadAuth();
        // Anything else fails closed when used (never falls back to the other mode).
        return mode.Equals("cookie", StringComparison.OrdinalIgnoreCase)
            ? new WebUploadAuth(WebUploadAuthMode.Cookie, get(CookieVariable))
            : new WebUploadAuth(WebUploadAuthMode.Invalid);
    }

    /// <summary>Adds the credential to a request to claude.ai, or throws an <see cref="AttachmentException"/> saying what to set.</summary>
    public void Apply(HttpRequestMessage req, ClaudeAuth auth)
    {
        switch (Mode)
        {
            case WebUploadAuthMode.Bearer:
                req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
                break;
            case WebUploadAuthMode.Cookie:
                if (string.IsNullOrWhiteSpace(cookie))
                    throw new AttachmentException($"{ModeVariable} is cookie but {CookieVariable} is empty, so the file was not uploaded.");
                if (cookie.Any(char.IsControl))
                    throw new AttachmentException($"{CookieVariable} is not a valid cookie header value, so the file was not uploaded.");
                req.Headers.TryAddWithoutValidation("Cookie", cookie.Trim());
                break;
            default:
                throw new AttachmentException($"{ModeVariable} must be bearer or cookie, so the file was not uploaded.");
        }
    }

    /// <summary>What to tell the owner when claude.ai refuses the credential.</summary>
    public string RefusedHint => Mode == WebUploadAuthMode.Cookie
        ? $"The cookie in {CookieVariable} (the Cookie header of a signed-in claude.ai browser session) may have expired or be wrong. "
          + $"After changing it, run /fyrd:down then /fyrd:up: Fyrd reads it only at startup."
        : $"Fyrd sent the Claude Code sign-in token, which this undocumented endpoint may not accept (unverified). "
          + $"Set {ModeVariable}=cookie and {CookieVariable} to the Cookie header of a signed-in claude.ai browser session, "
          + $"then run /fyrd:down and /fyrd:up: Fyrd reads both only at startup.";
}

public enum WebUploadAuthMode { Bearer, Cookie, Invalid }

/// <summary>
/// <c>POST https://claude.ai/api/&lt;orgUuid&gt;/upload</c>: the call the claude.ai/code web UI makes when a prompt with an
/// attachment is sent (docs/reference/cloud-session-web-api.md). Observed by a capture, not documented by Anthropic, so
/// it can change in any release; every refusal is raised as an <see cref="AttachmentException"/> and nothing falls back
/// to another route. Unverified: that <see cref="WebUploadAuth"/>'s credential is accepted, size and type limits, and how
/// long claude.ai keeps the file.
/// </summary>
public sealed class ClaudeWebUploads(HttpClient http, ClaudeCredentials credentials, WebUploadAuth? webAuth = null, TimeProvider? time = null) : IFiles
{
    private static readonly Uri Origin = new("https://claude.ai");
    private readonly WebUploadAuth _webAuth = webAuth ?? new WebUploadAuth();

    public async Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default)
    {
        var auth = credentials.Read();
        // The org uuid goes into the URL path, so it must be a uuid and nothing else.
        if (!Guid.TryParse(auth.OrganizationUuid, out var org))
            throw new AttachmentException("The organization uuid in ~/.claude.json is not a uuid, so the file was not uploaded.");
        // An expired token would only be refused; the CLI refreshes it on next use.
        if (_webAuth.Mode == WebUploadAuthMode.Bearer && auth.ExpiresAt <= (time ?? TimeProvider.System).GetUtcNow())
            throw new CloudSessionAuthException(401);

        using var form = new MultipartFormDataContent();
        var file = new StreamContent(content);
        file.Headers.ContentType = MediaTypeHeaderValue.TryParse(mimeType, out var ct2)
            ? ct2 : new MediaTypeHeaderValue("application/octet-stream");
        form.Add(file, "file", fileName);

        using var req = new HttpRequestMessage(HttpMethod.Post, new Uri(Origin, $"/api/{org:D}/upload")) { Content = form };
        _webAuth.Apply(req, auth);

        using var resp = await http.SendAsync(req, ct);
        var text = await resp.Content.ReadAsStringAsync(ct);
        var status = (int)resp.StatusCode;
        if (status is 401 or 403)
            throw new AttachmentException($"claude.ai refused the file upload (HTTP {status}), so the file was not attached. {_webAuth.RefusedHint}");
        if (status is 404 or 405 or 410)
            throw new AttachmentException($"claude.ai no longer has the file upload route (HTTP {status}); it is undocumented and may have changed. The file was not attached.");
        if (status is < 200 or >= 300)
            throw new AttachmentException($"claude.ai refused the file upload (HTTP {status}), so the file was not attached.");

        try
        {
            using var doc = JsonDocument.Parse(text);
            var r = doc.RootElement;
            // file_uuid is placed in a later event and used as a store key: only a uuid is accepted.
            var id = r.GetProperty("file_uuid").GetString();
            if (!Guid.TryParse(id, out var uuid)) throw new KeyNotFoundException();
            var mime = r.TryGetProperty("media_type", out var m) && m.GetString() is { Length: > 0 } mt ? mt : (mimeType ?? "application/octet-stream");
            return new UploadedFile(
                uuid.ToString("D"),
                r.TryGetProperty("file_name", out var n) && n.GetString() is { Length: > 0 } fn ? fn : fileName,
                mime,
                r.TryGetProperty("size_bytes", out var s) && s.TryGetInt64(out var sz) ? sz : 0,
                mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase));
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            throw new AttachmentException("claude.ai answered the file upload in a form Fyrd does not understand (the route may have changed), so the file was not attached.");
        }
    }
}
