export function crewPath(path: `/${string}`): string {
  return process.env.NEXT_PUBLIC_CREW_BASE_PATH === '/crew' ? `/crew${path}` : path;
}

export function crewRoutePath(browserPath: string): string | null {
  const scope = crewPath('/');
  return browserPath.startsWith(scope) ? browserPath.slice(scope.length - 1) : null;
}

export const crewApiBasePath = '/api/crew';

export function crewApiPath(path = ''): string {
  return crewPath(`${crewApiBasePath}${path}`);
}
