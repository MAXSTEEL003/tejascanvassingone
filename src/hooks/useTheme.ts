import { useSyncExternalStore } from 'react';

export type AppTheme = 'light' | 'dark';

const THEME_CHANGED_EVENT = 'tejas-theme-changed';

function readSavedTheme(): AppTheme {
  try {
    return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function getThemeSnapshot(): AppTheme {
  return typeof document !== 'undefined' && document.documentElement.classList.contains('dark')
    ? 'dark'
    : 'light';
}

function applyTheme(theme: AppTheme): void {
  if (typeof document === 'undefined') return;

  document.documentElement.classList.toggle('dark', theme === 'dark');
  document.documentElement.style.colorScheme = theme;
  document.getElementById('app-theme-color')?.setAttribute(
    'content',
    theme === 'dark' ? '#0a0a0a' : '#fafaf9',
  );
}

function subscribeToTheme(onChange: () => void): () => void {
  const handleStorage = (event: StorageEvent) => {
    if (event.key !== 'theme' && event.key !== null) return;
    applyTheme(readSavedTheme());
    onChange();
  };

  window.addEventListener(THEME_CHANGED_EVENT, onChange);
  window.addEventListener('storage', handleStorage);

  return () => {
    window.removeEventListener(THEME_CHANGED_EVENT, onChange);
    window.removeEventListener('storage', handleStorage);
  };
}

export function setAppTheme(theme: AppTheme): void {
  applyTheme(theme);
  try {
    localStorage.setItem('theme', theme);
  } catch {
    // Keep the current page theme even when storage is unavailable.
  }
  window.dispatchEvent(new Event(THEME_CHANGED_EVENT));
}

export function useTheme(): { isDark: boolean; toggleTheme: () => void } {
  const theme = useSyncExternalStore(subscribeToTheme, getThemeSnapshot, () => 'light');

  const toggleTheme = () => {
    setAppTheme(theme === 'dark' ? 'light' : 'dark');
  };

  return { isDark: theme === 'dark', toggleTheme };
}
