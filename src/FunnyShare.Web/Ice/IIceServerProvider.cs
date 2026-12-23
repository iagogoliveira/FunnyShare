namespace FunnyShare.Web.Ice;

public interface IIceServerProvider
{
    /// <returns>Vazio quando não há TURN disponível: o navegador usa só a conexão direta.</returns>
    Task<IReadOnlyList<IceServer>> GetAsync();
}
