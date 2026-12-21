namespace FunnyShare.Web.Security;

/// <summary>Limita quantas conexões simultâneas um mesmo IP pode abrir.</summary>
public sealed class ConnectionLimiter
{
    public const int MaxPerAddress = 50;

    private readonly Lock _lock = new();
    private readonly Dictionary<string, int> _counts = [];

    public bool TryAcquire(string address)
    {
        lock (_lock)
        {
            var count = _counts.GetValueOrDefault(address);
            if (count >= MaxPerAddress)
                return false;

            _counts[address] = count + 1;
            return true;
        }
    }

    public void Release(string address)
    {
        lock (_lock)
        {
            var count = _counts.GetValueOrDefault(address);
            if (count <= 1)
                _counts.Remove(address);
            else
                _counts[address] = count - 1;
        }
    }
}
