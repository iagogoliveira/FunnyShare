using System.Text.Json;

namespace FunnyShare.Web.Hubs;

/// <summary>
/// Mensagem de sinalização do WebRTC. O servidor só repassa o conteúdo,
/// quem interpreta é o navegador do outro lado.
/// </summary>
public sealed record SignalMessage(string Type, JsonElement? Description = null, JsonElement? Candidate = null)
{
    public bool HasKnownType => Type is "offer" or "answer" or "ice-candidate" or "restart"
        or "live" or "watch";
}
