namespace Fyrd.Core.CloudSessions;

/// <summary>
/// A file held by Claude after an upload. <see cref="Id"/> is the <c>file_uuid</c> the upload returned; a user event
/// refers to the file by it (see <see cref="ICloudSessions.SendWithFilesAsync"/>).
/// </summary>
public sealed record UploadedFile(string Id, string Filename, string MimeType, long SizeBytes, bool IsImage);

/// <summary>Uploads owner-attached files; <see cref="ClaudeOAuthUploads"/> is the only implementation.</summary>
public interface IFiles
{
    Task<UploadedFile> UploadAsync(Stream content, string fileName, string? mimeType, CancellationToken ct = default);
}

/// <summary>
/// An attachment could not be uploaded, or the message that carries it was not accepted. The text is written for the
/// owner and is shown as is; the file was not silently dropped and there is no other route for it.
/// </summary>
public sealed class AttachmentException(string message) : Exception(message);
