/** A phone, upright or on its side (not an iPad in a narrow window). */
export const isPhone = (): boolean => typeof screen !== 'undefined' && Math.min(screen.width, screen.height) < 600;
