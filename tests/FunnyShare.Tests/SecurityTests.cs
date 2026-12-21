using FunnyShare.Web.Security;

namespace FunnyShare.Tests;

public class SecurityTests
{
    [Fact]
    public void ConnectionLimiter_bloqueia_so_o_ip_que_passou_do_limite()
    {
        var limiter = new ConnectionLimiter();
        for (var i = 0; i < ConnectionLimiter.MaxPerAddress; i++)
            Assert.True(limiter.TryAcquire("10.0.0.1"));

        Assert.False(limiter.TryAcquire("10.0.0.1"));
        Assert.True(limiter.TryAcquire("10.0.0.2"));

        limiter.Release("10.0.0.1");
        Assert.True(limiter.TryAcquire("10.0.0.1"));
    }

    [Fact]
    public void MessageRateFilter_descarta_o_excesso_e_libera_no_segundo_seguinte()
    {
        var clock = new FakeClock();
        var filter = new MessageRateFilter(clock);
        var connection = new FakeConnection("1");

        for (var i = 0; i < MessageRateFilter.MaxPerSecond; i++)
            Assert.True(filter.IsAllowed(connection));
        Assert.False(filter.IsAllowed(connection));

        clock.Advance(TimeSpan.FromSeconds(1));
        Assert.True(filter.IsAllowed(connection));
    }
}
