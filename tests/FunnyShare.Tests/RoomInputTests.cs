using FunnyShare.Web.Rooms;

namespace FunnyShare.Tests;

public class RoomInputTests
{
    [Theory]
    [InlineData("  Reuniao-42 ", "reuniao-42")]
    [InlineData("   ", "")]
    [InlineData(null, "")]
    public void RoomId_remove_espacos_e_ignora_maiusculas(string? value, string expected) =>
        Assert.Equal(expected, RoomInput.RoomId(value));

    [Theory]
    [InlineData(" Ana ", "Ana")]
    [InlineData("", RoomInput.DefaultName)]
    [InlineData(null, RoomInput.DefaultName)]
    public void Name_usa_o_padrao_quando_vem_vazio(string? value, string expected) =>
        Assert.Equal(expected, RoomInput.Name(value));

    [Fact]
    public void Textos_longos_sao_cortados()
    {
        var longText = new string('a', 5000);

        Assert.Equal(RoomInput.MaxRoomLength, RoomInput.RoomId(longText).Length);
        Assert.Equal(RoomInput.MaxNameLength, RoomInput.Name(longText).Length);
        Assert.Equal(RoomInput.MaxChatLength, RoomInput.ChatText(longText).Length);
    }
}
