using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Tests;

public sealed class FakeFiles : IFiles
{
    private int _n;

    public List<(string Name, string? Mime, long Length)> Uploads { get; } = [];

    public Exception? Fail { get; set; }

    /// <summary>Rewrites what the next uploads return, to simulate an upstream that echoes odd values.</summary>
    public Func<UploadedFile, UploadedFile>? Echo { get; set; }

    public async Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default)
    {
        if (Fail is not null) throw Fail;
        using var ms = new MemoryStream();
        await content.CopyToAsync(ms, ct);
        Uploads.Add((fileName, mimeType, ms.Length));
        var mime = mimeType ?? "application/octet-stream";
        var file = new UploadedFile($"00000000-0000-4000-8000-{++_n:D12}", fileName, mime, ms.Length, mime.StartsWith("image/"));
        return Echo?.Invoke(file) ?? file;
    }
}
