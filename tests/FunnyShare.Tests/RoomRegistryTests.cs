using FunnyShare.Web.Rooms;

namespace FunnyShare.Tests;

public class RoomRegistryTests
{
    private readonly FakeClock _clock = new();
    private readonly RoomRegistry _rooms;

    public RoomRegistryTests() => _rooms = new RoomRegistry(_clock);

    [Fact]
    public void Join_devolve_quem_ja_estava_na_sala()
    {
        var ana = new Participant("1", "Ana");

        Assert.Empty(_rooms.Join("sala", "segredo", ana).Others);
        Assert.Equal(ana, Assert.Single(_rooms.Join("sala", "segredo", new Participant("2", "Bia")).Others));
    }

    [Fact]
    public void Join_recusa_conexao_que_ja_esta_em_uma_sala()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));

        Assert.Equal(JoinStatus.AlreadyInRoom, _rooms.Join("outra", "segredo", new Participant("1", "Ana")).Status);
        Assert.Equal("sala", _rooms.FindRoom("1"));
    }

    [Fact]
    public void Salas_diferentes_ficam_isoladas()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        _rooms.Join("outra", "segredo", new Participant("2", "Bia"));

        Assert.False(_rooms.AreInSameRoom("1", "2"));
        Assert.Empty(_rooms.OthersInRoom("1"));
    }

    [Fact]
    public void Leave_devolve_quem_ficou_e_apaga_a_sala_vazia()
    {
        var bia = new Participant("2", "Bia");
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        _rooms.Join("sala", "segredo", bia);

        Assert.Equal(bia, Assert.Single(_rooms.Leave("1")));
        Assert.Empty(_rooms.Leave("2"));
        Assert.Equal(JoinStatus.Joined, _rooms.Join("sala", "outra-senha", new Participant("3", "Caio")).Status);
    }

    [Fact]
    public void Leave_de_quem_nao_entrou_nao_faz_nada() => Assert.Empty(_rooms.Leave("ninguem"));

    [Fact]
    public void Convite_leva_a_sala_sem_a_senha()
    {
        var ana = new Participant("1", "Ana");
        _rooms.Join("sala", "segredo", ana);

        var result = _rooms.JoinByInvite(_rooms.CreateInvite("1", false)!, new Participant("2", "Bia"));

        Assert.Equal(JoinStatus.Joined, result.Status);
        Assert.Equal("sala", result.Access!.RoomId);
        Assert.Equal(ana, Assert.Single(result.Others));
    }

    [Fact]
    public void Convite_vale_24_horas()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        var code = _rooms.CreateInvite("1", false)!;

        _clock.Advance(RoomRegistry.InviteLifetime - TimeSpan.FromSeconds(1));
        Assert.Equal(JoinStatus.Joined, EnterWith(code, "2"));

        _clock.Advance(TimeSpan.FromSeconds(1));
        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(code, "3"));
    }

    [Fact]
    public void Novo_convite_so_cancela_os_anteriores_da_mesma_sala_quando_pedido()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        _rooms.Join("outra", "segredo", new Participant("2", "Bia"));
        var first = _rooms.CreateInvite("1", false)!;
        var second = _rooms.CreateInvite("1", false)!;
        var other = _rooms.CreateInvite("2", false)!;
        Assert.Equal(JoinStatus.Joined, EnterWith(first, "3"));

        var latest = _rooms.CreateInvite("1", true)!;

        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(first, "4"));
        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(second, "4"));
        Assert.Equal(JoinStatus.Joined, EnterWith(latest, "4"));
        Assert.Equal(JoinStatus.Joined, EnterWith(other, "5"));
        Assert.Equal("sala", _rooms.FindRoom("3")); // quem já entrou continua
    }

    [Fact]
    public void Convites_em_excesso_descartam_os_mais_antigos()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        var codes = new List<string>();
        for (var i = 0; i <= RoomRegistry.MaxInvitesPerRoom; i++)
        {
            codes.Add(_rooms.CreateInvite("1", false)!);
            _clock.Advance(TimeSpan.FromSeconds(1));
        }

        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(codes[0], "2"));
        Assert.Equal(JoinStatus.Joined, EnterWith(codes[1], "2"));
    }

    [Fact]
    public void Convite_nao_abre_outra_sala_que_usa_o_mesmo_codigo()
    {
        _rooms.Join("sala", "segredo", new Participant("1", "Ana"));
        var code = _rooms.CreateInvite("1", false)!;
        _rooms.Leave("1");
        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(code, "2"));

        _rooms.Join("sala", "nova-senha", new Participant("3", "Caio"));

        Assert.Equal(JoinStatus.InvalidInvite, EnterWith(code, "2"));
    }

    [Fact]
    public void Quem_nao_esta_em_uma_sala_nao_cria_convite() => Assert.Null(_rooms.CreateInvite("1", false));

    [Fact]
    public void Chave_da_sala_dispensa_a_senha_e_uma_errada_nao()
    {
        var key = _rooms.Join("sala", "segredo", new Participant("1", "Ana")).Access!.Key;

        Assert.Equal(JoinStatus.Joined, _rooms.Join("sala", "", new Participant("2", "Bia"), key).Status);
        Assert.Equal(JoinStatus.WrongPassword,
            _rooms.Join("sala", "", new Participant("3", "Caio"), new string('x', key.Length)).Status);
        Assert.Equal(JoinStatus.WrongPassword, _rooms.Join("sala", "", new Participant("3", "Caio")).Status);
    }

    [Fact]
    public void Sala_volta_com_a_mesma_chave_e_senha_depois_de_o_servidor_reiniciar()
    {
        var key = _rooms.Join("sala", "segredo", new Participant("1", "Ana")).Access!.Key;
        var restarted = new RoomRegistry(_clock);

        // a primeira a voltar entrou por convite e só tem a chave
        Assert.Equal(key, restarted.Join("sala", "", new Participant("2", "Bia"), key).Access!.Key);
        Assert.Equal(JoinStatus.WrongPassword, restarted.Join("sala", "chute", new Participant("4", "Eva")).Status);

        Assert.Equal(JoinStatus.Joined, restarted.Join("sala", "segredo", new Participant("1", "Ana"), key).Status);
        Assert.Equal(JoinStatus.Joined, restarted.Join("sala", "segredo", new Participant("3", "Caio")).Status);
        Assert.Equal(JoinStatus.WrongPassword, restarted.Join("sala", "chute", new Participant("4", "Eva")).Status);
    }

    [Fact]
    public void Convite_continua_valendo_se_quem_estava_sozinho_cai_e_volta()
    {
        var key = _rooms.Join("sala", "segredo", new Participant("1", "Ana")).Access!.Key;
        var code = _rooms.CreateInvite("1", false)!;
        _rooms.Leave("1");

        _rooms.Join("sala", "segredo", new Participant("2", "Ana"), key);

        Assert.Equal(JoinStatus.Joined, EnterWith(code, "3"));
    }

    private JoinStatus EnterWith(string code, string id) =>
        _rooms.JoinByInvite(code, new Participant(id, "Pessoa")).Status;

    [Fact]
    public void Entradas_simultaneas_nao_perdem_ninguem()
    {
        Parallel.For(0, 500, i => _rooms.Join("sala", "segredo", new Participant(i.ToString(), "Pessoa")));

        Assert.Equal(499, _rooms.OthersInRoom("0").Count);
    }
}
