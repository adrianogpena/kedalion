export interface Todo {
  id: string;
  text: string;
  done: boolean;
  /** Todoist only: `YYYY-MM-DD`, or a date-time when the task has a time. */
  due?: string;
  /** Todoist only: 2-4, 4 = p1. */
  priority?: 2 | 3 | 4;
  project?: string;
  labels?: string[];
}

export interface Snippet {
  id: string;
  label: string;
  text: string;
}

export interface TodoData {
  items: Todo[];
  remote: boolean;
}

export const MAX_TODOS = 200;
export const MAX_TODO = 200;
export const MAX_SCRATCH = 20000;
export const MAX_SNIPPETS = 50;
export const MAX_LABEL = 40;
export const MAX_SNIPPET = 2000;

export const cleanTodoText = (text: string): string => text.trim().slice(0, MAX_TODO);
export const cleanLabel = (label: string): string => label.trim().slice(0, MAX_LABEL);
export const cleanSnippetText = (text: string): string => text.slice(0, MAX_SNIPPET);

/** A filter that selects the current day contains the word `today`. */
export const filterIsToday = (filter: string): boolean => /\btoday\b/i.test(filter);
