using System.Threading.RateLimiting;

namespace FunnyShare.Web.Security;

/// <summary>Limita quantas senhas erradas um mesmo IP pode tentar por minuto.</summary>
public sealed class PasswordAttemptLimiter : IDisposable
{
    public const int MaxFailuresPerMinute = 10;

    private readonly PartitionedRateLimiter<string> _failures =
        PartitionedRateLimiter.Create<string, string>(address =>
            RateLimitPartition.GetFixedWindowLimiter(address, _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = MaxFailuresPerMinute,
                Window = TimeSpan.FromMinutes(1),
            }));

    public bool IsBlocked(string address)
    {
        // Pedir zero permissões só consulta o limite, sem gastar uma tentativa.
        using var lease = _failures.AttemptAcquire(address, 0);
        return !lease.IsAcquired;
    }

    public void RegisterFailure(string address) => _failures.AttemptAcquire(address).Dispose();

    public void Dispose() => _failures.Dispose();
}
