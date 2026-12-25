export const supportRoom = {
  relay: 'wss://relay.getappweaver.com',
  groupId: 'ofleablukoy',
};

const roomReference = `${new URL(supportRoom.relay).host}'${supportRoom.groupId}`;
export const supportChatPath = `/chat/?${new URLSearchParams({ nip29: roomReference })}`;
export const supportChatUrl = `https://getappweaver.com${supportChatPath}`;
