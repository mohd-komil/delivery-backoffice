export function crewPath(path: `/${string}`): string {
  return process.env.NEXT_PUBLIC_CREW_BASE_PATH === '/crew' ? `/crew${path}` : path;
}

export const crewApiBasePath = '/api/crew';

export function crewApiPath(path = ''): string {
  return crewPath(`${crewApiBasePath}${path}`);
}
