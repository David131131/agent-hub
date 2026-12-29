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

// Disambiguate only colliding names. Keep the hint stable when filtering or pinning
// and prefer the distinguishing parent over a long absolute path.
export function projectLocationHints(projects: readonly {name:string;path:string}[]): Map<string,string> {
  const groups = new Map<string,string[]>();
  for (const {name,path} of projects) {
    const key=name.trim().normalize('NFKC').toLowerCase();
    const paths=groups.get(key);
    if (paths) paths.push(path);
    else groups.set(key,[path]);
  }
  const hints=new Map<string,string>();
  for (const paths of groups.values()) {
    if(paths.length<2) continue;
    const parts=paths.map(path=>path.split(/[\\/]/).filter(Boolean));
    const parents=parts.map(p=>p.slice(0,-1));
    const folders=parents.every(p=>p.length) && new Set(parents.map(p=>p.join('/'))).size===paths.length
      ? parents : parts;
    let depth=1;
    const max=folders.reduce((n,row)=>Math.max(n,row.length),1);
    while(depth<max && new Set(folders.map(p=>p.slice(-depth).join('/'))).size<paths.length) depth++;
    paths.forEach((path,i)=>hints.set(path,folders[i].slice(-depth).join('/') || path));
  }
  return hints;
}
