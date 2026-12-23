using FunnyShare.Web.Rooms;

namespace FunnyShare.Tests;

public class RoomRegistryTests
{
    private readonly RoomRegistry _rooms = new();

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
    public void Entradas_simultaneas_nao_perdem_ninguem()
    {
        Parallel.For(0, 500, i => _rooms.Join("sala", "segredo", new Participant(i.ToString(), "Pessoa")));

        Assert.Equal(499, _rooms.OthersInRoom("0").Count);
    }
}
