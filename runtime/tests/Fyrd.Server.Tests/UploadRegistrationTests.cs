using Fyrd.Core.CloudSessions;
using Fyrd.Core.Config;
using Fyrd.Core.Tests;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Fyrd.Server.Tests;

/// <summary>The real host registration of <see cref="IFiles"/>: FyrdFactory replaces it with a fake, so it is built here without that override.</summary>
public sealed class UploadRegistrationTests
{
    private sealed class RealFilesFactory : WebApplicationFactory<Program>
    {
        public TempHome Home { get; } = new();

        protected override void ConfigureWebHost(IWebHostBuilder builder)
        {
            builder.UseSetting("Fyrd:Home", Home.Paths.Root);
            builder.UseSetting("Fyrd:DisableRunner", "true");
            // Only what the host needs to start is replaced; IFiles is deliberately left alone.
            builder.ConfigureTestServices(s =>
            {
                s.RemoveAll<ISecretProtector>();
                s.AddSingleton<ISecretProtector>(new FakeSecretProtector());
            });
        }

        protected override void Dispose(bool disposing)
        {
            base.Dispose(disposing);
            if (disposing) Home.Dispose();
        }
    }

    [Fact]
    public void TheHostUploadsThroughClaudeOAuthUploads_WithFyrdsOwnVersion()
    {
        using var factory = new RealFilesFactory();
        var files = Assert.IsType<ClaudeOAuthUploads>(factory.Services.GetRequiredService<IFiles>());
        Assert.Equal(ClaudeOAuthUploads.DefaultEndpoint, files.Endpoint);
        Assert.Equal("https://api.anthropic.com/api/oauth/file_upload", files.Endpoint.ToString());
        Assert.Equal(ServerVersion.Current, files.ClientVersion);
        Assert.NotEqual("0.0.0", files.ClientVersion);
        Assert.Matches(@"^\d+\.\d+\.\d+", files.ClientVersion);
    }

    [Fact]
    public void LeftoverRouteAndCookieSettings_DoNotChangeTheRegistration()
    {
        var vars = new[] { "FYRD_UPLOAD_ROUTE", "FYRD_CLAUDE_WEB_AUTH", "FYRD_CLAUDE_WEB_COOKIE" };
        var old = vars.ToDictionary(v => v, Environment.GetEnvironmentVariable);
        try
        {
            Environment.SetEnvironmentVariable("FYRD_UPLOAD_ROUTE", "web");
            Environment.SetEnvironmentVariable("FYRD_CLAUDE_WEB_AUTH", "cookie");
            Environment.SetEnvironmentVariable("FYRD_CLAUDE_WEB_COOKIE", "sessionKey=abc");
            using var factory = new RealFilesFactory();
            var files = Assert.IsType<ClaudeOAuthUploads>(factory.Services.GetRequiredService<IFiles>());
            Assert.Equal(ClaudeOAuthUploads.DefaultEndpoint, files.Endpoint);
        }
        finally { foreach (var (k, v) in old) Environment.SetEnvironmentVariable(k, v); }
    }
}
