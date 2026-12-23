using System.Text.Json.Serialization;

namespace FunnyShare.Web.Ice;

/// <summary>Servidor STUN ou TURN, no formato que o RTCPeerConnection espera.</summary>
public sealed record IceServer(
    IReadOnlyList<string> Urls,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Username = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? Credential = null);
