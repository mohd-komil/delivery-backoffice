import type { View, WorkspaceSection } from '@/lib/contracts';

export type WorkspaceNavIconName = WorkspaceSection | View;
type Tone = 'blue' | 'teal' | 'violet' | 'slate' | 'amber' | 'red' | 'green';

const icons = {
  deliveries: { tone: 'blue', path: 'm12 3 8 4.5v9L12 21l-8-4.5v-9L12 3ZM4 7.5l8 4.5 8-4.5M12 12v9M8 5.3l8 4.5' },
  calendar: { tone: 'blue', path: 'M8 3v4m8-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2 9h2m4 0h2m-8 3h2' },
  routes: { tone: 'teal', path: 'M8 6h7a3 3 0 0 1 0 6H9a3 3 0 0 0 0 6h7M8 6a2 2 0 1 0-4 0 2 2 0 0 0 4 0Zm12 12a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z' },
  staffing: { tone: 'violet', path: 'M14 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM3.5 20v-1a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v1M17 5a3.3 3.3 0 0 1 0 6.4M19 15.5a3.5 3.5 0 0 1 2 3.2V20' },
  directory: { tone: 'violet', path: 'M6 4h12a2 2 0 0 1 2 2v13a1 1 0 0 1-1 1H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM4 8H2m2 4H2m2 4H2m13-6a2 2 0 1 0-4 0 2 2 0 0 0 4 0Zm-5.5 6a3.5 3.5 0 0 1 7 0' },
  imports: { tone: 'slate', path: 'M4 8h15m-4-4 4 4-4 4m5 4H5m4-4-4 4 4 4' },
  email: { tone: 'blue', path: 'M5 5h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm-1 2 8 6 8-6' },
  skills: { tone: 'violet', path: 'M12 3l2.5 5.3 5.8.8-4.2 4.1 1 5.8-5.1-2.7-5.1 2.7 1-5.8-4.2-4.1 5.8-.8L12 3Z' },
  vehicles: { tone: 'teal', path: 'M3 16V6h12v10m0-7h4l3 4v3h-2m-4 0h-6m-4 0H3m7 1a2 2 0 1 0-4 0 2 2 0 0 0 4 0Zm10 0a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z' },
  planning: { tone: 'slate', path: 'M5 5h14v14H5zM9 5v14m3-10h4m-4 4h4m-4 3h2' },
  inbox: { tone: 'blue', path: 'M3 13 6 5h12l3 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5Zm0 0h5l2 3h4l2-3h5' },
  planned: { tone: 'blue', path: 'M8 3v4m8-4v4M4 10h16M6 5h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm3 10 2 2 4-4' },
  assigned: { tone: 'violet', path: 'M13 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0ZM3 20v-1a4 4 0 0 1 4-4h5m2 2 2 2 5-5' },
  in_progress: { tone: 'teal', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2' },
  partially_completed: { tone: 'amber', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-9v9h9m-9 0-6.4 6.4' },
  return_required: { tone: 'amber', path: 'M10 5 4 11l6 6m-6-6h10a5 5 0 0 1 5 5v3' },
  issues: { tone: 'red', path: 'M10.3 4.5a2 2 0 0 1 3.4 0l7.2 12.6a2 2 0 0 1-1.7 2.9H4.8a2 2 0 0 1-1.7-2.9l7.2-12.6ZM12 9v4m0 3h.01' },
  completed: { tone: 'green', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-13 0 3 3 5-6' },
} satisfies Record<WorkspaceNavIconName, { tone: Tone; path: string }>;

export function WorkspaceNavIcon({ name }: { name: WorkspaceNavIconName }) {
  const { tone, path } = icons[name];
  return <span aria-hidden="true" className="nav-icon" data-tone={tone}>
    <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor"
      strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" focusable="false">
      <path d={path} />
    </svg>
  </span>;
}
