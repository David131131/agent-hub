import { describe, expect, it } from 'vitest';
import { filterProjects, projectLocationHints } from '../desktop/src/shared/projectSearch.js';

type TestProject = Readonly<{
  id: string;
  name: string;
  path: string;
}>;

function createProjects(): readonly TestProject[] {
  return Object.freeze([
    Object.freeze({
      id: 'proj-zeta',
      name: 'Zeta 核心网关',
      path: '/Users/dev/Workspaces/Core/zeta-gateway',
    }),
    Object.freeze({
      id: 'proj-alpha',
      name: 'Alpha Console',
      path: '/Users/dev/Clients/Alpha-Console',
    }),
    Object.freeze({
      id: 'proj-mid',
      name: '智能看板项目',
      path: '/Users/dev/Internal/smart-dashboard',
    }),
    Object.freeze({
      id: 'proj-core-b',
      name: '账单服务',
      path: '/Users/dev/Services/core/Billing-API',
    }),
    Object.freeze({
      id: 'proj-core-a',
      name: 'Core Analytics',
      path: '/Users/dev/Archive/metrics-board',
    }),
  ]);
}

describe('filterProjects', () => {
  it('matches Chinese project names', () => {
    const projects = createProjects();

    expect(filterProjects(projects, '智能看板项目')).toEqual([projects[2]]);
    expect(filterProjects(projects, '看板')).toEqual([projects[2]]);
    expect(filterProjects(projects, '账单')).toEqual([projects[3]]);
  });

  it('matches full paths and path segments', () => {
    const projects = createProjects();

    expect(filterProjects(projects, '/Users/dev/Clients/Alpha-Console')).toEqual([projects[1]]);
    expect(filterProjects(projects, 'Clients/Alpha')).toEqual([projects[1]]);
    expect(filterProjects(projects, 'Internal/smart')).toEqual([projects[2]]);
  });

  it('ignores letter casing for both name and path', () => {
    const projects = createProjects();

    expect(filterProjects(projects, 'aLpHa cOnSoLe')).toEqual([projects[1]]);
    expect(filterProjects(projects, '/users/dev/clients/alpha-console')).toEqual([projects[1]]);
    expect(filterProjects(projects, 'BILLING-API')).toEqual([projects[3]]);
  });

  it('trims leading and trailing whitespace from queries', () => {
    const projects = createProjects();

    expect(filterProjects(projects, '  alpha console  ')).toEqual([projects[1]]);
    expect(filterProjects(projects, '\t智能看板\n')).toEqual([projects[2]]);
    expect(filterProjects(projects, '  /users/dev/services/core/billing-api \r\n')).toEqual([projects[3]]);
  });

  it.each(['', '   ', '\t \n\r', '\u3000'])(
    'returns all projects in original order for empty or whitespace-only query %j',
    (query) => {
      const projects = createProjects();

      expect(filterProjects(projects, query)).toEqual(projects);
    },
  );

  it('returns an empty array when nothing matches or input is empty', () => {
    const projects = createProjects();

    expect(filterProjects(projects, 'nonexistent-workspace-xyz')).toEqual([]);
    expect(filterProjects(projects, '不存在的项目')).toEqual([]);
    expect(filterProjects([], 'alpha')).toEqual([]);
    expect(filterProjects([], '')).toEqual([]);
  });

  it('preserves original order across multiple matches from name and path', () => {
    const projects = createProjects();

    const result = filterProjects(projects, 'core');
    expect(result.map((project) => project.id)).toEqual(['proj-zeta', 'proj-core-b', 'proj-core-a']);
    expect(result).toEqual([projects[0], projects[3], projects[4]]);
  });

  it('does not mutate the input array or project objects', () => {
    const projects = createProjects();
    const refs = [...projects];
    const snapshot = projects.map((project) => ({ ...project }));

    expect(Object.isFrozen(projects)).toBe(true);
    expect(projects.every((project) => Object.isFrozen(project))).toBe(true);

    expect(filterProjects(projects, '')).toEqual(snapshot);
    expect(filterProjects(projects, '   ')).toEqual(snapshot);

    const matched = filterProjects(projects, '  CORE  ');
    expect(matched).not.toBe(projects);
    expect(matched).toHaveLength(3);
    expect(matched[0]).toBe(refs[0]);
    expect(matched[1]).toBe(refs[3]);
    expect(matched[2]).toBe(refs[4]);

    expect(filterProjects(projects, '不存在')).toEqual([]);

    expect(projects).toEqual(snapshot);
    projects.forEach((project, index) => {
      expect(project).toBe(refs[index]);
    });
  });
});

describe('same-name projects', () => {
  const byPath = (path:string) => ({name:'同名项目',path});
  it('shows no extra information for unique names and uses the shortest distinguishing parent for twins', () => {
    expect(projectLocationHints(createProjects()).size).toBe(0);
    const projects=['/a/x/code','/b/x/code','/c/q/test'].map(byPath);
    const expected=new Map([['/a/x/code','a/x'],['/b/x/code','b/x'],['/c/q/test','c/q']]);
    expect(projectLocationHints(projects)).toEqual(expected);
    expect(projectLocationHints(projects.reverse())).toEqual(expected);
  });
  it('uses folders when aliases share a parent, even with mixed Windows separators', () => {
    const locations=projectLocationHints([{name:'Studio',path:'C:\\work\\design'}, {name:'studio',path:'C:/work/play'}]);
    expect([...locations.values()]).toEqual(['design','play']);
  });
});
