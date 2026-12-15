/** Whether the table has its side column (the same breakpoint as the layout). True where it cannot be asked. */
export const isWideScreen = (): boolean => (typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 960px)').matches : true);
