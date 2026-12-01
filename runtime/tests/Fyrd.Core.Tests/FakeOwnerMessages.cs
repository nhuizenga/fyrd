using Fyrd.Core.CloudSessions;

namespace Fyrd.Core.Tests;

public sealed class FakeOwnerMessages : IOwnerMessages
{
    private Exception? _next;

    private readonly object _lock = new();

    public List<(string SessionId, string Text)> Sent { get; } = [];

    /// <summary>Every send throws this while it is set.</summary>
    public Exception? Fail { get; set; }

    /// <summary>The next send throws <paramref name="e"/>; later sends succeed.</summary>
    public void ThrowOnNextCall(Exception e) => _next = e;

    /// <summary>The ids the next creates return, in order; once empty, creates return <see cref="DefaultCreatedId"/>.</summary>
    public Queue<string> CreatedIds { get; } = new();

    public string DefaultCreatedId { get; set; } = "session_ctl";

    /// <summary>Every create, with its description, working directory and CLI options.</summary>
    public List<(string SessionId, string Description, string WorkingDirectory, CreateOptions? Options)> Created { get; } = [];

    /// <summary>When set, each create records itself and then waits for this before returning (to run creates concurrently).</summary>
    public TaskCompletionSource? HoldCreate { get; set; }

    /// <summary>Runs on each send (session id, text) before it is recorded or fails.</summary>
    public Func<string, string, Task>? OnSend { get; set; }

    /// <summary>Every create throws this while it is set (sends are unaffected).</summary>
    public Exception? FailCreate { get; set; }

    /// <summary>Runs on each create before it returns (for example to register the new session with a fake cloud).</summary>
    public Func<string, Task>? OnCreate { get; set; }

    public async Task SendAsync(string sessionId, string text, CancellationToken ct = default)
    {
        if (OnSend is not null) await OnSend(sessionId, text);
        lock (_lock)
        {
            if (Fail is not null) throw Fail;
            if (_next is { } e) { _next = null; throw e; }
            Sent.Add((sessionId, text));
        }
    }

    public async Task<string> CreateAsync(string description, string workingDirectory, CreateOptions? options = null,
        CancellationToken ct = default)
    {
        string id;
        lock (_lock)
        {
            if (Fail is not null) throw Fail;
            if (FailCreate is not null) throw FailCreate;
            if (_next is { } e) { _next = null; throw e; }
            id = CreatedIds.Count > 0 ? CreatedIds.Dequeue() : DefaultCreatedId;
        }
        if (OnCreate is not null) await OnCreate(id);
        lock (_lock) Created.Add((id, description, workingDirectory, options));
        if (HoldCreate is { } hold) await hold.Task;
        return id;
    }
}
