/** The address book the contacts list shows, kept while the app runs (a book chosen once stays chosen when the screen is reopened). */
import { create } from 'zustand';

interface ContactsBookState {
  bookId: string | undefined;
  select: (bookId: string | undefined) => void;
}

export const useContactsBook = create<ContactsBookState>((set) => ({
  bookId: undefined,
  select: (bookId) => {
    set({ bookId });
  },
}));
