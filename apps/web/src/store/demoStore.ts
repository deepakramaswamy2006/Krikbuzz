import { create } from 'zustand';
import { initialChat, initialRooms, type Bucket } from '../data/demo';

type Chat = typeof initialChat[number];
type Room = typeof initialRooms[number];
type DemoState = {
  name: string;
  prediction: Bucket | null;
  chat: Chat[];
  reactions: string[];
  rooms: Room[];
  joinedRooms: string[];
  joinRoom: (id: string) => void;
  toast: string | null;
  notify: (message: string) => void;
  clearToast: () => void;
  setName: (name: string) => void;
  predict: (bucket: Bucket) => void;
  sendChat: (text: string) => void;
  react: (id: string) => void;
  addRoom: (name: string) => void;
};
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export const useDemoStore = create<DemoState>((set, get) => ({
  name: 'Guest Fan', prediction: null, chat: initialChat, reactions: [], rooms: initialRooms, joinedRooms: [], toast: null,
  notify: message => {
    clearTimeout(toastTimer);
    set({ toast: message });
    toastTimer = setTimeout(() => set({ toast: null }), 3500);
  },
  clearToast: () => set({ toast: null }),
  setName: name => set({ name }),
  predict: bucket => { set({ prediction: bucket }); get().notify('Demo prediction confirmed.'); },
  sendChat: text => {
    set(s => ({ chat: [...s.chat, { id: crypto.randomUUID(), name: s.name, initials: 'YO', text, time: 'Just now', likes: 0 }] }));
    get().notify('Message added to this demo.');
  },
  react: id => set(s => ({ reactions: s.reactions.includes(id) ? s.reactions.filter(x => x !== id) : [...s.reactions, id] })),
  joinRoom: id => {
    if (get().joinedRooms.includes(id)) return;
    set(s => ({ joinedRooms: [...s.joinedRooms, id], rooms: s.rooms.map(r => r.id === id ? { ...r, members: r.members + 1 } : r) }));
    get().notify("Joined local demo room.");
  },
  addRoom: name => {
    const id = crypto.randomUUID();
    set(s => ({ joinedRooms: [...s.joinedRooms, id], rooms: [...s.rooms, { id, name, members: 1, code: id.slice(0, 6).toUpperCase(), champion: 'Pending' }] }));
    get().notify('Local demo room created.');
  },
}));
