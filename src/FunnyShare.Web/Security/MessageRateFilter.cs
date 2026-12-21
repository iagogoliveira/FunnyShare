using Microsoft.AspNetCore.SignalR;

namespace FunnyShare.Web.Security;

/// <summary>
/// Descarta o que passar do limite de mensagens por segundo de cada conexão.
/// O SignalR processa uma chamada por vez em cada conexão, então a janela não precisa de lock.
/// </summary>
public sealed class MessageRateFilter(TimeProvider clock) : IHubFilter
{
    public const int MaxPerSecond = 120;

    public ValueTask<object?> InvokeMethodAsync(
        HubInvocationContext invocationContext,
        Func<HubInvocationContext, ValueTask<object?>> next) =>
        IsAllowed(invocationContext.Context) ? next(invocationContext) : ValueTask.FromResult<object?>(null);

    public bool IsAllowed(HubCallerContext connection)
    {
        if (!connection.Items.TryGetValue(typeof(Window), out var value) || value is not Window window)
            connection.Items[typeof(Window)] = window = new Window { StartedAt = clock.GetTimestamp() };

        if (clock.GetElapsedTime(window.StartedAt) >= TimeSpan.FromSeconds(1))
        {
            window.StartedAt = clock.GetTimestamp();
            window.Count = 0;
        }

        return ++window.Count <= MaxPerSecond;
    }

    private sealed class Window
    {
        public long StartedAt { get; set; }
        public int Count { get; set; }
    }
}
