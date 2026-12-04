using System.Globalization;
using System.Text;
using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Hub;

/// <summary>
/// The text that goes with attached files. The files themselves travel as <c>file_attachments</c> of a user event
/// (<see cref="ICloudSessions.SendWithFilesAsync"/>); the session finds them under <c>/root/.claude/uploads/</c>, so
/// nothing here tells it to download anything and no credential is ever written into the text.
/// </summary>
public static class Attachments
{
    /// <summary>The message text: the owner's own, or a pointer to the files when the files are the whole message.</summary>
    public static string MessageText(string text, IReadOnlyList<UploadedFile> files)
    {
        var t = text.Trim();
        return t.Length > 0 || files.Count == 0 ? t : files.Count == 1 ? "See the attached file." : "See the attached files.";
    }

    /// <summary>The user event posted just before an answer to a question, which carries that answer's files.</summary>
    public const string AnswerFilesMessage =
        "The owner attached these files to their answer to your pending question; the answer itself follows.";

    /// <summary>An answer's text with a note naming the files that were sent in the message before it.</summary>
    public static string AnswerText(string text, IReadOnlyList<UploadedFile> files)
    {
        var t = text.Trim();
        if (files.Count == 0) return t;
        var names = string.Join(", ", files.Select(f => "\"" + SafeName(f.Filename) + "\""));
        var note = $"(Attached with this answer, in the message just before it: {names}.)";
        return t.Length == 0 ? note : t + "\n\n" + note;
    }

    /// <summary>A file name made safe to show an agent: it ends up in a quoted name and in a path under the uploads folder.</summary>
    public static string SafeName(string name)
    {
        // Drop anything that could end the quoted name or hide/reorder it: control, format (bidi overrides,
        // zero-width), line/paragraph separators, unassigned and private-use characters.
        var sb = new StringBuilder();
        foreach (var r in name.EnumerateRunes())
        {
            if (Rune.GetUnicodeCategory(r) is UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.LineSeparator
                or UnicodeCategory.ParagraphSeparator or UnicodeCategory.OtherNotAssigned or UnicodeCategory.PrivateUse
                or UnicodeCategory.Surrogate) continue;
            if (r.Value is '`' or '"' or '\'' or '<' or '>' or '\\' or '/') continue;
            sb.Append(r.ToString());
        }
        var clean = sb.ToString().Trim();
        if (clean.Length > 200)
        {
            // Cut at 200 UTF-16 units without splitting a surrogate pair, then trim again: the result is stable under SafeName.
            var cut = 200;
            if (char.IsHighSurrogate(clean[cut - 1])) cut--;
            clean = clean[..cut].Trim();
        }
        return clean.Length == 0 || clean is "." or ".." ? "file" : clean;
    }

    public static string SafeMime(string mime) =>
        mime.Length <= 100 && mime.All(c => char.IsAsciiLetterOrDigit(c) || c is '/' or '.' or '+' or '-') ? mime : "application/octet-stream";
}
