using System.Net.Http.Headers;
using System.Text.Json;

namespace Fyrd.Core.CloudSessions;

/// <summary>
/// A file held by claude.ai after an upload. <see cref="Id"/> is the <c>file_uuid</c> the upload returned; a user event
/// refers to the file by it (see <see cref="ICloudSessions.SendWithFilesAsync"/>).
/// </summary>
public sealed record UploadedFile(string Id, string Filename, string MimeType, long SizeBytes, bool IsImage);

/// <summary>Uploads owner-attached files; implemented by <see cref="ClaudeOAuthUploads"/> (the default) and <see cref="ClaudeWebUploads"/> (opt-in), chosen by <see cref="UploadRoute"/>.</summary>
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
/// How Fyrd authenticates to the claude.ai web upload endpoint, used only when <c>FYRD_UPLOAD_ROUTE=web</c> (see
/// <see cref="UploadRoute"/>). This is the one place that decides it.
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
          + $"After changing it, run /fyrd:down then /fyrd:up: Fyrd reads it when it first uploads a file after starting."
        : $"Fyrd sent the Claude Code sign-in token, which claude.ai's web route has been seen to refuse (HTTP 403). "
          + $"Set {ModeVariable}=cookie and {CookieVariable} to the Cookie header of a signed-in claude.ai browser session, "
          + $"then run /fyrd:down and /fyrd:up: Fyrd reads both when it first uploads a file after starting. "
          + $"Or drop FYRD_UPLOAD_ROUTE=web to use the default OAuth route.";
}

public enum WebUploadAuthMode { Bearer, Cookie, Invalid }

/// <summary>
/// <c>POST https://claude.ai/api/&lt;orgUuid&gt;/upload</c>: the call the claude.ai/code web UI makes when a prompt with an
/// attachment is sent (docs/reference/cloud-session-web-api.md). Observed by a capture, not documented by Anthropic, so
/// it can change in any release; every refusal is raised as an <see cref="AttachmentException"/> and nothing falls back
/// to another route. Opt-in (<c>FYRD_UPLOAD_ROUTE=web</c>): with the OAuth bearer token this route returned 403 in the owner's
/// live run, with an owner-supplied cookie it worked.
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

/// <summary>
/// Chooses the upload route in one place. <c>FYRD_UPLOAD_ROUTE</c>: <c>oauth</c> (the default, <see cref="ClaudeOAuthUploads"/>) or
/// <c>web</c> (<see cref="ClaudeWebUploads"/>, with <see cref="WebUploadAuth"/>'s <c>FYRD_CLAUDE_WEB_*</c> settings, which apply
/// to <c>web</c> only). An unknown value fails closed when a file is uploaded; it never selects the other route. The
/// environment is read when the server first needs <see cref="IFiles"/> (the first attachment after startup), not on every call.
/// </summary>
public static class UploadRoute
{
    public const string Variable = "FYRD_UPLOAD_ROUTE";

    public static IFiles Create(HttpClient http, ClaudeCredentials credentials, string clientVersion, Func<string, string?>? get = null, TimeProvider? time = null)
    {
        get ??= Environment.GetEnvironmentVariable;
        var route = get(Variable)?.Trim();
        if (string.IsNullOrEmpty(route) || route.Equals("oauth", StringComparison.OrdinalIgnoreCase))
            return new ClaudeOAuthUploads(http, credentials, clientVersion, time);
        if (route.Equals("web", StringComparison.OrdinalIgnoreCase))
            return new ClaudeWebUploads(http, credentials, WebUploadAuth.FromEnvironment(get), time);
        return new InvalidRouteUploads();
    }

    private sealed class InvalidRouteUploads : IFiles
    {
        public Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default) =>
            throw new AttachmentException($"{Variable} must be oauth or web, so the file was not uploaded.");
    }
}
