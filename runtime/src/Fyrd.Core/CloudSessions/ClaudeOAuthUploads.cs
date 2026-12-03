using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;

namespace Fyrd.Core.CloudSessions;

/// <summary>
/// <c>POST https://api.anthropic.com/api/oauth/file_upload</c>: the cookie-free upload route the Claude Code CLI itself uses,
/// authenticated with the Claude Code OAuth access token (<c>Authorization: Bearer</c>) from <see cref="ClaudeCredentials"/>.
/// It is undocumented and can change in any release (docs/reference/cloud-session-web-api.md, "The OAuth route"), so every
/// refusal is an <see cref="AttachmentException"/> and nothing falls back to another route. Fyrd identifies itself with its
/// own <c>User-Agent</c> and <c>anthropic-client-version</c>; it does not present itself as the claude CLI.
/// Not yet verified live with Fyrd's own request: that a session reads a file uploaded this way when a
/// <c>file_attachments</c> event lists its id.
/// The messages never contain the response body or the token.
/// </summary>
public sealed class ClaudeOAuthUploads(
    HttpClient http, ClaudeCredentials credentials, string clientVersion = "0.0.0", TimeProvider? time = null, Uri? endpoint = null) : IFiles
{
    /// <summary>The one place the upload URL is set (tests pass their own).</summary>
    public static readonly Uri DefaultEndpoint = new("https://api.anthropic.com/api/oauth/file_upload");

    /// <summary>How much of a response body is read (only for a 2xx and a 413; other statuses never read it); more is treated as malformed so a buggy or hostile server cannot exhaust memory.</summary>
    public const int MaxResponseBytes = 1024 * 1024;

    /// <summary>The URL uploads are posted to.</summary>
    public Uri Endpoint { get; } = endpoint ?? DefaultEndpoint;

    /// <summary>Sent as the <c>User-Agent</c> suffix and <c>anthropic-client-version</c>: the Fyrd server's own version.</summary>
    public string ClientVersion { get; } = clientVersion;

    private const string Reauth = "Run `claude auth login` to sign in to Claude Code again, then retry.";

    public async Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default)
    {
        var auth = credentials.Read();
        // An expired token would only be refused; the CLI refreshes it on next use.
        if (auth.ExpiresAt <= (time ?? TimeProvider.System).GetUtcNow())
            throw new CloudSessionAuthException(401);

        var name = FormName(fileName);
        var sentMime = ContentTypeFor(name);
        using var form = new MultipartFormDataContent { HeaderEncodingSelector = (_, _) => Encoding.UTF8 };
        var file = new StreamContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue(sentMime);
        // Written by hand (and not validated): .NET would not escape a quote or backslash in the name.
        file.Headers.TryAddWithoutValidation("Content-Disposition",
            "form-data; name=\"file\"; filename=\"" + name.Replace("\\", "\\\\").Replace("\"", "\\\"") + "\"");
        form.Add(file);

        using var req = new HttpRequestMessage(HttpMethod.Post, Endpoint) { Content = form };
        req.Headers.Authorization = new AuthenticationHeaderValue("Bearer", auth.AccessToken);
        req.Headers.TryAddWithoutValidation("User-Agent", $"fyrd/{ClientVersion}");
        req.Headers.TryAddWithoutValidation("anthropic-client-version", ClientVersion);

        using var resp = await http.SendAsync(req, HttpCompletionOption.ResponseHeadersRead, ct);
        var status = (int)resp.StatusCode;
        const string NotAttached = "The file was not attached.";
        // The body is only needed for a 2xx (file_uuid) and a 413 (max_bytes); every other status is answered without reading it,
        // so a cut-off or stalled body cannot hide that status's own message.
        string? text = null;
        if (status is >= 200 and < 300 or 413)
        {
            try { text = await ReadCappedAsync(resp.Content, BodyBudget(), ct); }
            catch (IOException) { throw new AttachmentException($"The connection to Claude broke while it was answering the file upload. {NotAttached}"); }
        }
        switch (status)
        {
            case 400:
                throw new AttachmentException($"Claude rejected the file upload request (HTTP 400): it did not accept how Fyrd sent the file. {NotAttached}");
            case 401 or 403:
                throw new AttachmentException($"Claude refused the file upload (HTTP {status}). The Claude Code sign-in token may be missing the user:file_upload scope, "
                    + $"may have been revoked, or your organization's policy may not allow file sends. {Reauth} {NotAttached}");
            case 404 or 405 or 410:
                throw new AttachmentException($"Claude no longer has the file upload route (HTTP {status}); it is undocumented and may have changed. {NotAttached}");
            case 413:
                throw new AttachmentException(MaxBytes(text ?? "") is { } max
                    ? $"Claude refused the file as too large (HTTP 413; its limit is {max / 1024 / 1024} MB). {NotAttached}"
                    : $"Claude refused the file as too large (HTTP 413). {NotAttached}");
            case 429:
                throw new AttachmentException($"Claude is rate limiting file uploads (HTTP 429). Wait a bit and retry. {NotAttached}");
            case >= 500 and <= 599:
                throw new AttachmentException($"Claude had a server error on the file upload (HTTP {status}). Retry in a moment. {NotAttached}");
            case < 200 or >= 300:
                throw new AttachmentException($"Claude refused the file upload (HTTP {status}). {NotAttached}");
        }

        try
        {
            if (text is null) throw new KeyNotFoundException();
            using var doc = JsonDocument.Parse(text);
            var r = doc.RootElement;
            // file_uuid is placed in a later event and used as a store key: only a uuid is accepted.
            if (!Guid.TryParse(r.GetProperty("file_uuid").GetString(), out var uuid)) throw new KeyNotFoundException();
            var mime = r.TryGetProperty("media_type", out var m) && m.ValueKind == JsonValueKind.String && m.GetString() is { Length: > 0 } mt ? mt : sentMime;
            return new UploadedFile(
                uuid.ToString("D"),
                r.TryGetProperty("file_name", out var n) && n.ValueKind == JsonValueKind.String && n.GetString() is { Length: > 0 } fn ? fn : name,
                mime,
                r.TryGetProperty("size_bytes", out var s) && s.ValueKind == JsonValueKind.Number && s.TryGetInt64(out var sz) ? sz : 0,
                mime.StartsWith("image/", StringComparison.OrdinalIgnoreCase));
        }
        catch (Exception e) when (e is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            throw new AttachmentException($"Claude answered the file upload in a form Fyrd does not understand (the route may have changed). {NotAttached}");
        }
    }

    /// <summary>The CLI's rule: the extension's MIME type only for these images and videos, else application/octet-stream.</summary>
    public static string ContentTypeFor(string fileName) => Path.GetExtension(fileName).ToLowerInvariant() switch
    {
        ".png" => "image/png",
        ".jpg" or ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        ".mp4" => "video/mp4",
        ".mov" => "video/quicktime",
        ".webm" => "video/webm",
        ".m4v" => "video/x-m4v",
        ".mkv" => "video/x-matroska",
        _ => "application/octet-stream",
    };

    // CR/LF are stripped (they would end the header line); the part always has a filename.
    private static string FormName(string fileName)
    {
        var name = new string(fileName.Where(c => c is not ('\r' or '\n') && !char.IsControl(c)).ToArray()).Trim();
        return name.Length == 0 ? "file" : name;
    }

    // The HttpClient timeout stops applying once the headers have arrived, so the body read gets the same budget again.
    private TimeSpan BodyBudget() => http.Timeout > TimeSpan.Zero && http.Timeout != Timeout.InfiniteTimeSpan ? http.Timeout : TimeSpan.FromMinutes(5);

    // Null when the body is longer than the cap (callers treat that as a body they cannot use).
    // The budget running out is a TaskCanceledException(TimeoutException), the same shape HttpClient.Timeout gives, which the endpoint
    // answers as "Claude did not respond in time."; the caller's own cancellation propagates unchanged.
    private static async Task<string?> ReadCappedAsync(HttpContent content, TimeSpan budget, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(budget);
        try { return await ReadCappedCoreAsync(content, limit.Token); }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested && limit.IsCancellationRequested)
        {
            throw new TaskCanceledException("The response body was not received in time.", new TimeoutException());
        }
    }

    private static async Task<string?> ReadCappedCoreAsync(HttpContent content, CancellationToken ct)
    {
        await using var stream = await content.ReadAsStreamAsync(ct);
        var buf = new byte[MaxResponseBytes + 1];
        var n = 0;
        while (n < buf.Length)
        {
            var read = await stream.ReadAsync(buf.AsMemory(n), ct);
            if (read == 0) break;
            n += read;
        }
        return n > MaxResponseBytes ? null : Encoding.UTF8.GetString(buf, 0, n);
    }

    private static long? MaxBytes(string body)
    {
        try
        {
            using var doc = JsonDocument.Parse(body);
            return doc.RootElement.TryGetProperty("error", out var e) && e.TryGetProperty("details", out var d)
                && d.TryGetProperty("max_bytes", out var m) && m.ValueKind == JsonValueKind.Number && m.TryGetInt64(out var v) && v > 0 ? v : null;
        }
        catch (Exception ex) when (ex is JsonException or InvalidOperationException) { return null; }
    }
}
