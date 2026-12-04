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

    private ClaudeOAuthUploads Api(HttpMessageHandler h, TimeProvider? time = null) => new(new HttpClient(h), new ClaudeCredentials(_home), "9.9.9", time);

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

    [Fact]
    public async Task Upload_TokenExpiringExactlyNow_FailsClosed_WithoutARequest()
    {
        var h = new FakeHandler(HttpStatusCode.Created, Real);
        var now = new FixedClock(DateTimeOffset.FromUnixTimeMilliseconds(4102444800000));
        await Assert.ThrowsAsync<CloudSessionAuthException>(() => Api(h, now).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Empty(h.Requests);
        // One millisecond earlier it is still valid.
        var before = new FixedClock(DateTimeOffset.FromUnixTimeMilliseconds(4102444800000 - 1));
        await Api(h, before).UploadAsync(new MemoryStream([1]), "a", null);
        Assert.Single(h.Requests);
    }

    [Theory]
    [InlineData(HttpStatusCode.Created, "does not understand")]
    [InlineData(HttpStatusCode.RequestEntityTooLarge, "too large")]
    [InlineData(HttpStatusCode.Unauthorized, "claude auth login")]
    public async Task Upload_ResponseBodyOverTheCap_FailsClosed_AndKeepsTheStatusMessage(HttpStatusCode status, string expected)
    {
        // A valid-looking body padded past the cap: it must not be accepted.
        var big = $$"""{"file_uuid":"{{Uuid}}","pad":"{{new string('x', ClaudeOAuthUploads.MaxResponseBytes)}}"}""";
        var e = await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(status, big)).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.DoesNotContain("xxxx", e.Message);
        Assert.Contains(expected, e.Message);
        Assert.EndsWith("The file was not attached.", e.Message);
    }

    [Theory]
    [InlineData(HttpStatusCode.Created)]
    [InlineData(HttpStatusCode.RequestEntityTooLarge)]
    public async Task Upload_EndlessBody_IsNotReadBeyondTheCap(HttpStatusCode status)
    {
        var body = new ProbeStream(endless: true);
        var h = new StreamHandler(status, body);
        await Assert.ThrowsAsync<AttachmentException>(() => Api(h).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.Equal(ClaudeOAuthUploads.MaxResponseBytes + 1, body.BytesServed);
    }

    [Fact]
    public async Task Upload_BodyStallingAfterTheHeaders_TimesOutWithinTheBudget()
    {
        var body = new ProbeStream(stall: true);
        var api = new ClaudeOAuthUploads(new HttpClient(new StreamHandler(HttpStatusCode.Created, body)) { Timeout = TimeSpan.FromMilliseconds(300) },
            new ClaudeCredentials(_home), "9.9.9");
        var sw = System.Diagnostics.Stopwatch.StartNew();
        var e = await Assert.ThrowsAsync<TaskCanceledException>(() => api.UploadAsync(new MemoryStream([1]), "a", null).WaitAsync(TimeSpan.FromSeconds(10)));
        Assert.IsType<TimeoutException>(e.InnerException);
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(10), $"took {sw.Elapsed}");
    }

    [Fact]
    public async Task Upload_CallerCancelWhileTheBodyStalls_PropagatesAsCancellation()
    {
        var body = new ProbeStream(stall: true);
        var api = new ClaudeOAuthUploads(new HttpClient(new StreamHandler(HttpStatusCode.Created, body)) { Timeout = TimeSpan.FromMinutes(5) },
            new ClaudeCredentials(_home), "9.9.9");
        using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(200));
        var e = await Assert.ThrowsAnyAsync<OperationCanceledException>(() => api.UploadAsync(new MemoryStream([1]), "a", null, cts.Token));
        Assert.False(e.InnerException is TimeoutException);
    }

    [Fact]
    public async Task Upload_ConnectionResetMidBodyOn200_FailsClosed()
    {
        var body = new ProbeStream(resetAfter: 5);
        var e = await Assert.ThrowsAsync<AttachmentException>(() => Api(new StreamHandler(HttpStatusCode.Created, body)).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.EndsWith("The file was not attached.", e.Message);
        Assert.DoesNotContain("reset-secret", e.Message);
        Assert.DoesNotContain(Token, e.Message);
    }

    [Fact]
    public async Task Upload_ConnectionResetMidBodyOn413_FailsClosed()
    {
        var body = new ProbeStream(resetAfter: 5);
        var e = await Assert.ThrowsAsync<AttachmentException>(() => Api(new StreamHandler(HttpStatusCode.RequestEntityTooLarge, body)).UploadAsync(new MemoryStream([1]), "a", null));
        Assert.EndsWith("The file was not attached.", e.Message);
        Assert.DoesNotContain("reset-secret", e.Message);
    }

    [Theory]
    [InlineData(HttpStatusCode.Unauthorized, "claude auth login")]
    [InlineData(HttpStatusCode.Forbidden, "claude auth login")]
    [InlineData(HttpStatusCode.BadRequest, "rejected the file upload request")]
    [InlineData(HttpStatusCode.NotFound, "may have changed")]
    [InlineData((HttpStatusCode)429, "rate limiting")]
    [InlineData(HttpStatusCode.InternalServerError, "server error")]
    public async Task Upload_OtherStatuses_NeverReadTheBody_SoAResetOrStallDoesNotHideTheirMessage(HttpStatusCode status, string expected)
    {
        foreach (var body in new[] { new ProbeStream(resetAfter: 0), new ProbeStream(stall: true) })
        {
            var e = await Assert.ThrowsAsync<AttachmentException>(() => Api(new StreamHandler(status, body)).UploadAsync(new MemoryStream([1]), "a", null).WaitAsync(TimeSpan.FromSeconds(10)));
            Assert.Contains(expected, e.Message);
            Assert.EndsWith("The file was not attached.", e.Message);
            Assert.Equal(0, body.ReadCalls);
        }
    }

    // A response whose body is a real stream, so the memory bound and the failure modes are exercised.
    private sealed class StreamHandler(HttpStatusCode status, Stream body) : HttpMessageHandler
    {
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            await request.Content!.ReadAsStringAsync(ct);
            return new HttpResponseMessage(status) { Content = new StreamContent(body) };
        }
    }

    private sealed class ProbeStream(bool endless = false, bool stall = false, int resetAfter = -1) : Stream
    {
        private long _served;
        public long BytesServed => Interlocked.Read(ref _served);
        public int ReadCalls { get; private set; }

        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken ct = default)
        {
            ReadCalls++;
            if (stall) { await Task.Delay(Timeout.Infinite, ct); return 0; }
            if (resetAfter >= 0 && _served >= resetAfter) throw new IOException("reset-secret", new System.Net.Sockets.SocketException(10054));
            var n = resetAfter >= 0 ? (int)Math.Min(buffer.Length, resetAfter - _served) : buffer.Length;
            if (!endless && resetAfter < 0) return 0;
            buffer.Span[..n].Fill((byte)'x');
            Interlocked.Add(ref _served, n);
            return n;
        }

        public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken ct) => ReadAsync(buffer.AsMemory(offset, count), ct).AsTask();
        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }

    [Fact]
    public async Task Upload_ValidJsonFollowedByPaddingPastTheCap_IsRejected_NotTruncatedAndAccepted()
    {
        var body = $$"""{"file_uuid":"{{Uuid}}"}""" + new string(' ', ClaudeOAuthUploads.MaxResponseBytes);
        await Assert.ThrowsAsync<AttachmentException>(() =>
            Api(new FakeHandler(HttpStatusCode.Created, body)).UploadAsync(new MemoryStream([1]), "a", null));
    }

    [Fact]
    public async Task Upload_ResponseBodyExactlyAtTheCap_IsStillRead()
    {
        var prefix = $$"""{"file_uuid":"{{Uuid}}","pad":" """.TrimEnd();
        var body = prefix + new string('x', ClaudeOAuthUploads.MaxResponseBytes - System.Text.Encoding.UTF8.GetByteCount(prefix) - 2) + "\"}";
        Assert.Equal(ClaudeOAuthUploads.MaxResponseBytes, System.Text.Encoding.UTF8.GetByteCount(body));
        var file = await Api(new FakeHandler(HttpStatusCode.Created, body)).UploadAsync(new MemoryStream([1]), "a", null);
        Assert.Equal(Uuid, file.Id);
    }

    [Fact]
    public async Task LeftoverRouteAndCookieSettings_HaveNoEffect_BecauseNothingReadsThem()
    {
        // The web route and its settings were removed; the class reads no environment and always posts to the OAuth endpoint.
        var vars = new[] { "FYRD_UPLOAD_ROUTE", "FYRD_CLAUDE_WEB_AUTH", "FYRD_CLAUDE_WEB_COOKIE" };
        var old = vars.ToDictionary(v => v, Environment.GetEnvironmentVariable);
        try
        {
            Environment.SetEnvironmentVariable("FYRD_UPLOAD_ROUTE", "web");
            Environment.SetEnvironmentVariable("FYRD_CLAUDE_WEB_AUTH", "cookie");
            Environment.SetEnvironmentVariable("FYRD_CLAUDE_WEB_COOKIE", "sessionKey=abc");
            var h = new FakeHandler(HttpStatusCode.Created, Real);
            await Api(h).UploadAsync(new MemoryStream([1]), "a.txt", null);
            var r = h.Requests.Single().Request;
            Assert.Equal("https://api.anthropic.com/api/oauth/file_upload", r.RequestUri!.ToString());
            Assert.False(r.Headers.Contains("Cookie"));
            Assert.Equal($"Bearer {Token}", r.Headers.Authorization!.ToString());
        }
        finally { foreach (var (k, v) in old) Environment.SetEnvironmentVariable(k, v); }
    }
}
