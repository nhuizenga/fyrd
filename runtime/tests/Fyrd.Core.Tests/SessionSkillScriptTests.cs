using System.Diagnostics;
using Fyrd.Core.Hub;

namespace Fyrd.Core.Tests;

public sealed class SessionSkillScriptTests : IDisposable
{
    private readonly string _dir = Path.Combine(Path.GetTempPath(), "fyrd-script-" + Guid.NewGuid());

    public SessionSkillScriptTests() => Directory.CreateDirectory(_dir);

    public void Dispose()
    {
        if (Directory.Exists(_dir)) Directory.Delete(_dir, true);
    }

    [Fact]
    public void Render_IsOneMarkedBlock_ThatInstallsThePluginFromThePublicRepository()
    {
        var script = SessionSkillScript.Render();
        var lines = script.Split('\n');
        Assert.Equal("# >>> fyrd plugin >>>", lines[0]);
        Assert.Equal("# <<< fyrd plugin <<<", lines[^2]);
        Assert.Equal("", lines[^1]);
        Assert.Contains("    claude plugin marketplace add nhuizenga/fyrd", lines);
        Assert.Contains("    claude plugin install fyrd@fyrd --scope user", lines);
        Assert.Equal(") || true", lines[^3]);
        // It holds no skill text, so it is the same block every time.
        Assert.Equal(script, SessionSkillScript.Render());
        Assert.DoesNotContain("exit", script, StringComparison.Ordinal);
    }

    [Fact]
    public void Render_WithAVersion_HasTheMarkerLineUnderTheFirstLine_AndNoOtherChange()
    {
        var script = SessionSkillScript.Render("0.2.73");
        var lines = script.Split('\n');
        Assert.Equal("# >>> fyrd plugin >>>", lines[0]);
        Assert.Equal("# fyrd 0.2.73", lines[1]);
        Assert.Equal(SessionSkillScript.Render(), string.Join("\n", lines.Where((_, i) => i != 1)));
        Assert.NotEqual(script, SessionSkillScript.Render("0.2.74"));
        Assert.Equal(SessionSkillScript.Render(), SessionSkillScript.Render(" "));
        Assert.Equal(SessionSkillScript.Render("0.2.73"), SessionSkillScript.Render(" 0.2.73 "));
    }

    [Fact]
    public void PluginSkillName_IsTheNameClaudeCodeGivesAPluginSkill() =>
        Assert.Equal("fyrd:stacked-pull-requests", SessionSkillScript.PluginSkillName("stacked-pull-requests"));

    /// <summary>A <c>claude</c> on the PATH that logs its arguments and exits with <paramref name="exit"/>.</summary>
    private string FakeClaude(int exit)
    {
        var bin = Path.Combine(_dir, "bin");
        Directory.CreateDirectory(bin);
        var file = Path.Combine(bin, "claude");
        File.WriteAllText(file, $"#!/bin/sh\necho \"$*\" >> '{Path.Combine(_dir, "calls")}'\nexit {exit}\n");
        File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return bin;
    }

    private (int Exit, string Output) Run(string script, string shell, string path)
    {
        var file = Path.Combine(_dir, "setup-" + Guid.NewGuid().ToString("N") + ".sh");
        File.WriteAllText(file, script);
        var start = new ProcessStartInfo(shell) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false };
        start.ArgumentList.Add(file);
        start.Environment["PATH"] = path;
        // The block writes Claude Code's user settings: keep them in the test's own folder.
        start.Environment["HOME"] = Home;
        start.Environment.Remove("CLAUDE_CONFIG_DIR");
        using var p = Process.Start(start)!;
        var stdout = p.StandardOutput.ReadToEnd();
        var stderr = p.StandardError.ReadToEnd();
        p.WaitForExit();
        return (p.ExitCode, stdout + stderr);
    }

    private static string SystemPath => Environment.GetEnvironmentVariable("PATH") is { Length: > 0 } p ? p : "/usr/bin:/bin";

    private string Home => Path.Combine(_dir, "home");

    private string SettingsFile => Path.Combine(Home, ".claude", "settings.json");

    private static string? Find(string command) =>
        (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator)
            .Select(d => Path.Combine(d, command)).FirstOrDefault(File.Exists);

    /// <summary>A folder holding the fake <c>claude</c> and a link to <c>python3</c>, to put alone on the PATH; null without python3.</summary>
    private string? OnlyPython()
    {
        if (Find("python3") is not { } real) return null;
        var bin = FakeClaude(0);
        File.CreateSymbolicLink(Path.Combine(bin, "python3"), real);
        return bin;
    }

    private System.Text.Json.Nodes.JsonNode Settings() => System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(SettingsFile))!;

    private static string[] Allow(System.Text.Json.Nodes.JsonNode settings) =>
        settings["permissions"]!["allow"]!.AsArray().Select(n => n!.GetValue<string>()).ToArray();

    [Fact]
    public void Render_AllowsEveryRemoteSessionTool_WithPython3Only()
    {
        Assert.Equal("mcp__claude-code-remote__*", SessionSkillScript.RemoteToolsRule);
        var script = SessionSkillScript.Render();
        Assert.Contains("'mcp__claude-code-remote__*'", script, StringComparison.Ordinal);
        Assert.DoesNotContain("node", script, StringComparison.Ordinal);
    }

    /// <summary>With no settings file, the block makes one that allows the remote tools.</summary>
    [Fact]
    public void TheBlock_CreatesTheSettings_WithTheRemoteToolsAllowed()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Assert.Equal((0, "after 0\n"), Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin));
        Assert.Equal(["mcp__claude-code-remote__*"], Allow(Settings()));
    }

    /// <summary>The owner's own settings stay, the rule is added once, and running the block again adds nothing.</summary>
    [Fact]
    public void TheBlock_AddsTheRuleToExistingSettings_Once()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Directory.CreateDirectory(Path.GetDirectoryName(SettingsFile)!);
        File.WriteAllText(SettingsFile, """{"model":"opus","permissions":{"allow":["Bash(ls:*)"],"deny":["WebFetch"]},"enabledPlugins":{"x@y":true}}""");
        var script = SessionSkillScript.Render() + SessionSkillScript.Render();
        Assert.Equal(0, Run(script, "/bin/sh", bin).Exit);
        var settings = Settings();
        Assert.Equal(["Bash(ls:*)", "mcp__claude-code-remote__*"], Allow(settings));
        Assert.Equal("opus", settings["model"]!.GetValue<string>());
        Assert.Equal("WebFetch", settings["permissions"]!["deny"]![0]!.GetValue<string>());
        Assert.True(settings["enabledPlugins"]!["x@y"]!.GetValue<bool>());
        Assert.False(File.Exists(SettingsFile + ".fyrd"));
    }

    /// <summary>
    /// Settings Fyrd can't merge into are left as they are, with one line saying so that never echoes the file, and
    /// the script goes on.
    /// </summary>
    [Theory]
    [InlineData("[]")]
    [InlineData("[1]")]
    [InlineData("\"text\"")]
    [InlineData("""{"permissions":{"allow":"Bash"}}""")]
    [InlineData("""{"permissions":[]}""")]
    [InlineData("""{"permissions":{"allow":{}}}""")]
    [InlineData("not json")]
    [InlineData("""{"env":{"ANTHROPIC_API_KEY":"sk-secret"}""")]
    public void TheBlock_LeavesSettingsItCannotChangeAlone(string content)
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Directory.CreateDirectory(Path.GetDirectoryName(SettingsFile)!);
        File.WriteAllText(SettingsFile, content);
        var (exit, output) = Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin);
        Assert.Equal(0, exit);
        Assert.Equal($"after 0\nfyrd: {SettingsFile} is not settings Fyrd can change, so mcp__claude-code-remote__* is not allowed\n", output);
        Assert.Equal(content, File.ReadAllText(SettingsFile));
    }

    /// <summary>An empty file, and a <c>permissions</c> or <c>allow</c> that is JSON null, count as empty: the rule is added.</summary>
    [Theory]
    [InlineData("")]
    [InlineData(" \n")]
    [InlineData("{}")]
    [InlineData("""{"permissions":null}""")]
    [InlineData("""{"permissions":{"allow":null}}""")]
    public void TheBlock_TreatsEmptySettingsAndNullAsEmpty(string content)
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Directory.CreateDirectory(Path.GetDirectoryName(SettingsFile)!);
        File.WriteAllText(SettingsFile, content);
        Assert.Equal((0, "after 0\n"), Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin));
        Assert.Equal(["mcp__claude-code-remote__*"], Allow(Settings()));
    }

    /// <summary>A settings file that can't be read (here a directory, which fails even as root) is left alone with the one line.</summary>
    [Fact]
    public void TheBlock_LeavesSettingsItCannotReadAlone()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Directory.CreateDirectory(SettingsFile);
        var (exit, output) = Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin);
        Assert.Equal((0, $"after 0\nfyrd: {SettingsFile} is not settings Fyrd can change, so mcp__claude-code-remote__* is not allowed\n"), (exit, output));
        Assert.True(Directory.Exists(SettingsFile));
    }

    /// <summary>Settings that can't be written (the config dir is a file) get one line, not a traceback, and the script goes on.</summary>
    [Fact]
    public void TheBlock_SaysSo_WhenTheSettingsCannotBeWritten()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        var dir = Path.Combine(_dir, "config");
        File.WriteAllText(dir, "a file, not a folder");
        var (exit, output) = Run($"CLAUDE_CONFIG_DIR='{dir}'\nexport CLAUDE_CONFIG_DIR\nset -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin);
        Assert.Equal((0, $"after 0\nfyrd: could not write {dir}/settings.json, so mcp__claude-code-remote__* is not allowed\n"), (exit, output));
        Assert.Equal("a file, not a folder", File.ReadAllText(dir));
    }

    /// <summary>When the temporary file can't be written (it is a directory), the settings stay as they were.</summary>
    [Fact]
    public void TheBlock_LeavesTheSettingsAsTheyWere_WhenTheTemporaryFileCannotBeWritten()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        Directory.CreateDirectory(Path.GetDirectoryName(SettingsFile)!);
        File.WriteAllText(SettingsFile, """{"model":"opus"}""");
        Directory.CreateDirectory(SettingsFile + ".fyrd");
        var (exit, output) = Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", bin);
        Assert.Equal((0, $"after 0\nfyrd: could not write {SettingsFile}, so mcp__claude-code-remote__* is not allowed\n"), (exit, output));
        Assert.Equal("""{"model":"opus"}""", File.ReadAllText(SettingsFile));
    }

    /// <summary>Without python3 the block says so in one line, allows nothing, and the script goes on.</summary>
    [Fact]
    public void WithoutPython3_TheBlockSaysSo_AndTheScriptGoesOn()
    {
        if (OperatingSystem.IsWindows()) return;
        var (exit, output) = Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", "/bin/sh", FakeClaude(0));
        Assert.Equal((0, "after 0\nfyrd: python3 was not found, so mcp__claude-code-remote__* is not allowed in Claude Code settings\n"), (exit, output));
        Assert.False(File.Exists(SettingsFile));
    }

    [Fact]
    public void TheBlock_WritesUnderClaudeConfigDir_WhenItIsSet()
    {
        if (OperatingSystem.IsWindows() || OnlyPython() is not { } bin) return;
        var dir = Path.Combine(_dir, "config");
        Assert.Equal(0, Run($"CLAUDE_CONFIG_DIR='{dir}'\nexport CLAUDE_CONFIG_DIR\n" + SessionSkillScript.Render(), "/bin/sh", bin).Exit);
        Assert.True(File.Exists(Path.Combine(dir, "settings.json")));
        Assert.False(File.Exists(SettingsFile));
    }

    [Fact]
    public void Compose_WithoutAScriptOfTheOwners_IsTheBlock()
    {
        Assert.Equal(SessionSkillScript.Render("1.2.3"), SessionSkillScript.Compose(null, "1.2.3"));
        Assert.Equal(SessionSkillScript.Render("1.2.3"), SessionSkillScript.Compose(" \n\t", "1.2.3"));
    }

    /// <summary>The block comes first, so an <c>exit</c> in the owner's script can't skip it; the owner's script follows unchanged.</summary>
    [Fact]
    public void Compose_PutsTheBlockFirst_ThenTheOwnersScript()
    {
        Assert.Equal(SessionSkillScript.Render("1.2.3") + "apt-get install -y jq\nexit 0\n",
            SessionSkillScript.Compose("apt-get install -y jq\r\nexit 0\n\n\n", "1.2.3"));
    }

    [Fact]
    public void Compose_KeepsALeadingShebangLineFirst()
    {
        Assert.Equal("#!/bin/bash\n" + SessionSkillScript.Render() + "echo hi\n", SessionSkillScript.Compose("#!/bin/bash\necho hi"));
    }

    /// <summary>A Fyrd block pasted with the owner's script, current or from before the plugin, is taken out: the current one is put in.</summary>
    [Fact]
    public void NormalizeCustom_TakesOutEveryFyrdBlock()
    {
        var legacy = "# >>> fyrd session skills (generated) >>>\nold\n# <<< fyrd session skills <<<\n";
        var text = "echo a\n" + SessionSkillScript.Render("0.1.0") + "echo b\n" + legacy + "echo c\n";
        Assert.Equal("echo a\necho b\necho c\n", SessionSkillScript.NormalizeCustom(text));
        Assert.Null(SessionSkillScript.NormalizeCustom(SessionSkillScript.Render("0.1.0")));
        var composed = SessionSkillScript.Compose("echo a\n", "0.1.0");
        Assert.Equal(composed, SessionSkillScript.Compose(SessionSkillScript.Compose(composed, "0.1.0"), "0.1.0"));
    }

    /// <summary>A begin line with no end line is kept, with everything after it: nothing of the owner's is lost.</summary>
    [Fact]
    public void NormalizeCustom_KeepsABlockWithoutItsEnd()
    {
        var text = "echo a\n# >>> fyrd plugin >>>\necho mine\n";
        Assert.Equal(text, SessionSkillScript.NormalizeCustom(text));
    }

    [Fact]
    public void NormalizeCustom_RefusesAScriptThatIsTooLong()
    {
        Assert.Throws<ArgumentException>(() => SessionSkillScript.NormalizeCustom(new string('x', SessionSkillScript.MaxCustomLength + 1)));
        Assert.NotNull(SessionSkillScript.NormalizeCustom(new string('x', SessionSkillScript.MaxCustomLength)));
    }

    /// <summary>The composed script run for real: the block runs, then the owner's script, which may end in <c>exit</c>.</summary>
    [Fact]
    public void TheComposedScript_RunsTheBlock_AndThenTheOwnersScript()
    {
        if (OperatingSystem.IsWindows()) return;
        var script = SessionSkillScript.Compose("#!/bin/sh\nset -eu\necho mine\nexit 0\n");
        Assert.Equal((0, "mine\n"), Run(script, "sh", FakeClaude(0) + ":/usr/bin:/bin"));
        Assert.Equal(4, File.ReadAllLines(Path.Combine(_dir, "calls")).Length);
    }

    /// <summary>The block run for real by a POSIX shell, inside a script with content of its own before and after it.</summary>
    [Theory]
    [InlineData("sh")]
    [InlineData("bash")]
    public void TheBlock_RunsTheClaudeCli_AndLeavesTheRestOfTheScriptRunning(string shell)
    {
        if (OperatingSystem.IsWindows()) return;
        var path = FakeClaude(0) + ":/usr/bin:/bin";
        var (exit, output) = Run("set -eu\necho before\n" + SessionSkillScript.Render() + "echo after $?\n", shell, path);
        Assert.Equal((0, "before\nafter 0\n"), (exit, output));
        Assert.Equal(
            "plugin marketplace add nhuizenga/fyrd\nplugin marketplace update fyrd\nplugin install fyrd@fyrd --scope user\nplugin update fyrd@fyrd\n",
            File.ReadAllText(Path.Combine(_dir, "calls")));
    }

    /// <summary>Every CLI call fails (no network, say): the script around the block still runs, under <c>set -e</c> too.</summary>
    [Theory]
    [InlineData("sh")]
    [InlineData("bash")]
    public void WhenTheCliFails_TheBlockDoesNotStopTheScript(string shell)
    {
        if (OperatingSystem.IsWindows()) return;
        var path = FakeClaude(1) + ":/usr/bin:/bin";
        Assert.Equal((0, "after 0\n"), Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", shell, path));
        Assert.Equal(4, File.ReadAllLines(Path.Combine(_dir, "calls")).Length);
    }

    [Theory]
    [InlineData("sh")]
    [InlineData("bash")]
    public void WithoutTheCli_TheBlockSaysSo_AndTheScriptGoesOn(string shell)
    {
        if (OperatingSystem.IsWindows()) return;
        var empty = Path.Combine(_dir, "empty");
        Directory.CreateDirectory(empty);
        // Only the shell's own builtins: no claude anywhere on the PATH.
        var (exit, output) = Run("set -eu\n" + SessionSkillScript.Render() + "echo after $?\n", Path.Combine("/bin", shell), empty);
        Assert.Equal(0, exit);
        Assert.Contains("the claude command was not found", output, StringComparison.Ordinal);
        // stdout first: the script went on after the block.
        Assert.StartsWith("after 0\n", output, StringComparison.Ordinal);
    }

    /// <summary>Under <c>set -C</c> (noclobber) in the script around it, the option is still on after the block.</summary>
    [Fact]
    public void TheBlock_LeavesTheScriptsOwnOptionsAlone()
    {
        if (OperatingSystem.IsWindows()) return;
        var probe = Path.Combine(_dir, "probe");
        File.WriteAllText(probe, "kept");
        var tail = $"if (echo lost > '{probe}') 2>/dev/null; then echo noclobber off; else echo noclobber on; fi\n";
        Assert.Equal((0, "noclobber on\n"), Run("set -C\n" + SessionSkillScript.Render() + tail, "sh", FakeClaude(0) + ":" + SystemPath));
        Assert.Equal("kept", File.ReadAllText(probe));
    }
}
