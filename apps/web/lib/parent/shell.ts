/**
 * One width for every parent page. Phone-first: at 360px the cap never binds,
 * so the single column and bottom bar feel exactly as before. On tablet and
 * desktop the column widens to a readable measure (max-w-5xl) instead of the
 * old max-w-md phone column leaving most of the screen empty; pages pair
 * cards in a two-column grid at lg where that helps reading (PARENT_GRID).
 * Deliberately wider surfaces keep their own width: chat (two panes),
 * timetable (week grid) and live classes (video measure).
 */
export const PARENT_SHELL = "flex w-full max-w-5xl flex-col gap-4 [overflow-wrap:anywhere]";

/** Same measure as PARENT_SHELL, cards paired side by side on desktop. */
export const PARENT_GRID = "grid w-full max-w-5xl gap-4 [overflow-wrap:anywhere] lg:grid-cols-2";
