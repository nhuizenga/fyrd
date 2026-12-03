using System.Net;
using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Tests;

public sealed class OAuthUploadsTests : IDisposable
{
    private const string Org = "11111111-2222-4333-8444-555555555555";
    private const string Token = "tok-secret-123";
    private const string Uuid = "050f77bb-2f33-424e-952e-8d5f86b2cab7";
    // The response the owner's live run returned (2026-12-03), with the elided fields filled in.
    private const string Real = $$"""{"success":true,"path":null,"sanitized_name":null,"file_kind":"blob","file_uuid":"{{Uuid}}","file_name":"probe.txt","created_at":"2026-12-03T00:00:00Z","user_uuid":"u","size_bytes":38,"media_type":"application/octet-stream","uuid":"{{Uuid}}"}""";
    private readonly string _home = Path.Combine(Path.GetTempPath(), "fyrd-oauth-" + Guid.NewGuid());

    public OAuthUploadsTests()
    {
        Directory.CreateDirectory(Path.Combine(_home, ".claude"));
        WriteCreds(4102444800000);
        File.WriteAllText(Path.Combine(_home, ".claude.json"), $$$"""{"oauthAccount":{"organizationUuid":"{{{Org}}}"}}""");
    }

    private void WriteCreds(long expires) => File.WriteAllText(Path.Combine(_home, ".claude", ".credentials.json"),
        $$$"""{"claudeAiOauth":{"accessToken":"{{{Token}}}","expiresAt":{{{expires}}}}}""");

    public void Dispose()
    {
        if (Directory.Exists(_home)) Directory.Delete(_home, recursive: true);
    }

    private ClaudeOAuthUploads Api(FakeHandler h, TimeProvider? time = null) => new(new HttpClient(h), new ClaudeCredentials(_home), "9.9.9", time);

    private sealed class FixedClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }

    [Fact]
    public async Task Upload_PostsOneFilePart_ToTheOAuthRoute_WithFyrdsOwnIdentity_AndParsesTheRealResponse()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        var file = await Api(h).UploadAsync(new MemoryStream("hello"u8.ToArray()), "probe.txt", "text/plain");

        var r = Assert.Single(h.Requests);
        Assert.Equal(HttpMethod.Post, r.Request.Method);
        Assert.Equal("https://api.anthropic.com/api/oauth/file_upload", r.Request.RequestUri!.ToString());
        Assert.Equal($"Bearer {Token}", r.Request.Headers.Authorization!.ToString());
        Assert.Equal("fyrd/9.9.9", r.Request.Headers.UserAgent.ToString());
        Assert.Equal("9.9.9", r.Request.Headers.GetValues("anthropic-client-version").Single());
        Assert.False(r.Request.Headers.Contains("Cookie"));
        Assert.False(r.Request.Headers.Contains("x-organization-uuid"));
        Assert.False(r.Request.Headers.Contains("anthropic-version"));
        Assert.False(r.Request.Headers.Contains("anthropic-beta"));
        Assert.DoesNotContain(Org, r.Request.RequestUri.ToString());
        Assert.StartsWith("multipart/form-data", r.Request.Content!.Headers.ContentType!.MediaType);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(r.Body!, "Content-Disposition"));
        Assert.Contains("name=\"file\"; filename=\"probe.txt\"", r.Body);
        Assert.Contains("application/octet-stream", r.Body);
        Assert.DoesNotContain("text/plain", r.Body);
        Assert.Equal(new UploadedFile(Uuid, "probe.txt", "application/octet-stream", 38, false), file);
    }

    [Fact]
    public async Task Upload_ImageKeepsItsMime_AndIsFlagged()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real.Replace("application/octet-stream", "image/png"));
        var file = await Api(h).UploadAsync(new MemoryStream([1]), "shot.PNG", "application/whatever");
        Assert.Contains("Content-Type: image/png", h.Requests.Single().Body);
        Assert.True(file.IsImage);
    }

    [Theory]
    [InlineData("a.png", "image/png")] [InlineData("a.jpg", "image/jpeg")] [InlineData("a.jpeg", "image/jpeg")]
    [InlineData("a.gif", "image/gif")] [InlineData("a.webp", "image/webp")] [InlineData("a.mp4", "video/mp4")]
    [InlineData("a.mov", "video/quicktime")] [InlineData("a.webm", "video/webm")] [InlineData("a.m4v", "video/x-m4v")]
    [InlineData("a.mkv", "video/x-matroska")] [InlineData("a.svg", "application/octet-stream")]
    [InlineData("a.md", "application/octet-stream")] [InlineData("noext", "application/octet-stream")]
    public void ContentTypeFor_FollowsTheCliAllowlist(string name, string expected) =>
        Assert.Equal(expected, ClaudeOAuthUploads.ContentTypeFor(name));

    [Fact]
    public async Task Upload_FileNameWithCrLfAndQuotes_IsSanitisedInTheHeader()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        await Api(h).UploadAsync(new MemoryStream([1]), "a\r\nX-Evil: 1\"b\\c.txt", null);
        var body = h.Requests.Single().Body!;
        Assert.Contains("filename=\"aX-Evil: 1\\\"b\\\\c.txt\"", body);
        Assert.DoesNotContain("filename=\"a\r\n", body);
    }

    [Fact]
    public async Task Upload_EmptyName_StillSendsAFilename()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        await Api(h).UploadAsync(new MemoryStream([1]), "\r\n", null);
        Assert.Contains("filename=\"file\"", h.Requests.Single().Body);
    }

    [Fact]
    public async Task Upload_ResponseWithoutOptionalFields_FallsBackToTheRequest()
    {
        var h = new FakeHandler(HttpStatusCode.Created, $$"""{"file_uuid":"{{Uuid}}"}""");
        var file = await Api(h).UploadAsync(new MemoryStream([1]), "x.txt", null);
        Assert.Equal(new UploadedFile(Uuid, "x.txt", "application/octet-stream", 0, false), file);
    }

    [Theory]
    [InlineData(HttpStatusCode.BadRequest, "rejected the file upload request")]
    [InlineData(HttpStatusCode.Unauthorized, "user:file_upload")]
    [InlineData(HttpStatusCode.Forbidden, "user:file_upload")]
    [InlineData(HttpStatusCode.NotFound, "may have changed")]
    [InlineData(HttpStatusCode.MethodNotAllowed, "may have changed")]
    [InlineData(HttpStatusCode.Gone, "may have changed")]
    [InlineData(HttpStatusCode.RequestEntityTooLarge, "too large")]
    [InlineData((HttpStatusCode)429, "rate limiting")]
    [InlineData(HttpStatusCode.InternalServerError, "server error")]
    [InlineData(HttpStatusCode.BadGateway, "server error")]
    [InlineData(HttpStatusCode.ServiceUnavailable, "server error")]
    [InlineData(HttpStatusCode.Conflict, "refused the file upload")]
    public async Task Upload_Errors_AreOwnerReadable_WithoutBodyOrToken(HttpStatusCode status, string expected)
    {
        var body = $"upstream-secret-body {Token} sessionKey=abc";
        var e = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(status, body)).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Contains(expected, e.Message);
        Assert.Contains("not attached", e.Message);
        Assert.DoesNotContain("upstream-secret-body", e.Message);
        Assert.DoesNotContain(Token, e.Message);
        Assert.DoesNotContain("sessionKey", e.Message);
        Assert.DoesNotContain("ookie", e.Message);
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized)]
    [InlineData(HttpStatusCode.Forbidden)]
    public async Task Upload_Refused_SuggestsSigningInAgain(HttpStatusCode status)
    {
        var e = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(status, "{}")).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Contains("claude auth login", e.Message);
        Assert.Contains($"HTTP {(int)status}", e.Message);
    }

    [Fact]
    public async Task Upload_TooLarge_UsesMaxBytesWhenPresent()
    {
        var e = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(HttpStatusCode.RequestEntityTooLarge, """{"error":{"details":{"max_bytes":31457280}}}""")).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Contains("30 MB", e.Message);
        var none = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(HttpStatusCode.RequestEntityTooLarge, "<html>")).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Contains("413", none.Message);
        Assert.DoesNotContain("MB", none.Message);
    }

    [Theory]
    [InlineData("""{"nope":1}""")]
    [InlineData("""{"file_uuid":"../../x"}""")]
    [InlineData("""{"file_uuid":5}""")]
    [InlineData("not json")]
    [InlineData("")]
    public async Task Upload_MalformedResponse_Throws_WithoutTheBody(string body)
    {
        var e = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(HttpStatusCode.Created, body)).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.DoesNotContain("nope", e.Message);
    }

    [Fact]
    public async Task Upload_ExpiredToken_FailsClosed_WithoutARequest()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        var late = new FixedClock(DateTimeOffset.FromUnixTimeMilliseconds(4102444800000 + 1));
        await Assert.ThrowsAsync<CloudSessionAuthException>(() => Api(h, late).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Empty(h.Requests);
    }

    [Fact]
    public async Task Upload_MissingCredentials_FailsClosed_WithoutARequest()
    {
        File.Delete(Path.Combine(_home, ".claude", ".credentials.json"));
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        await Assert.ThrowsAsync<ClaudeAuthMissingException>(() => Api(h).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Empty(h.Requests);
    }

    private IFiles Route(FakeHandler h, Dictionary<string, string> env) =>
        UploadRoute.Create(new HttpClient(h), new ClaudeCredentials(_home), "9.9.9", k => env.GetValueOrDefault(k));

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("oauth")]
    [InlineData(" OAuth ")]
    public async Task Route_DefaultsToOAuth(string? value)
    {
        var env = new Dictionary<string, string>();
        if (value is not null) env[UploadRoute.Variable] = value;
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        await Route(h, env).UploadAsync(new MemoryStream([1]), "a.txt", null);
        Assert.Equal("https://api.anthropic.com/api/oauth/file_upload", h.Requests.Single().Request.RequestUri!.ToString());
    }

    [Fact]
    public async Task Route_Web_UsesTheWebRoute_WithItsCookieSettings()
    {
        var h = new FakeHandler(HttpStatusCode.OK, Real);
        var env = new Dictionary<string, string>
        {
            [UploadRoute.Variable] = "web", [WebUploadAuth.ModeVariable] = "cookie", [WebUploadAuth.CookieVariable] = "sessionKey=abc",
        };
        await Route(h, env).UploadAsync(new MemoryStream([1]), "a.txt", null);
        var r = h.Requests.Single().Request;
        Assert.Equal($"https://claude.ai/api/{Org}/upload", r.RequestUri!.ToString());
        Assert.Equal("sessionKey=abc", r.Headers.GetValues("Cookie").Single());
    }

    [Theory]
    [InlineData("nonsense")]
    [InlineData("cookie")]
    [InlineData("web2")]
    public async Task Route_Unknown_FailsClosed_AtUse_WithoutAnyRequest(string value)
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        var files = Route(h, new Dictionary<string, string> { [UploadRoute.Variable] = value });
        var e = await Assert.ThrowsAsync<AttachmentException>(() => files.UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Contains(UploadRoute.Variable, e.Message);
        Assert.Empty(h.Requests);
    }

    [Fact]
    public async Task Route_OAuth_IgnoresTheWebCookieSettings()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        var env = new Dictionary<string, string>
        {
            [WebUploadAuth.ModeVariable] = "cookie", [WebUploadAuth.CookieVariable] = "sessionKey=abc",
        };
        await Route(h, env).UploadAsync(new MemoryStream([1]), "a.txt", null);
        var r = h.Requests.Single().Request;
        Assert.StartsWith("https://api.anthropic.com/", r.RequestUri!.ToString());
        Assert.False(r.Headers.Contains("Cookie"));
        Assert.Equal($"Bearer {Token}", r.Headers.Authorization!.ToString());
        // Even an invalid web mode does not matter to the default route.
        env[WebUploadAuth.ModeVariable] = "nonsense";
        var h2 = new FakeHandler(HttpStatusCode.Created, Real);
        await Route(h2, env).UploadAsync(new MemoryStream([1]), "a.txt", null);
        Assert.Single(h2.Requests);
    }
}
