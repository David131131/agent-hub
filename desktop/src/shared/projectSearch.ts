export function filterProjects<T extends { name: string; path: string }>(
  projects: readonly T[],
  query: string,
): readonly T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return projects;

  return projects.filter(
    (project) => project.name.toLowerCase().includes(needle) || project.path.toLowerCase().includes(needle),
  );
}
