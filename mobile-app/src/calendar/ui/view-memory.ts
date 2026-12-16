/** The view the calendar was last left on, kept while the app runs so coming back finds the same view. */
import { create } from 'zustand';
import type { CalendarView } from '../route';

export const useLastView = create<{ view: CalendarView }>(() => ({ view: 'month' }));
