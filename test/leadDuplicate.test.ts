import { describe, expect, it } from 'vitest';
import { duplicateTasks } from '../src/core/leadDuplicate.js';

describe('duplicateTasks', () => {
  describe('positive cases', () => {
    it('matches tasks with different titles when instructions and acceptance match', () => {
      const a = {
        title: '补充导出测试',
        instructions: '为导出功能增加单元测试',
        acceptance: 'npm test 通过',
      };
      const b = {
        title: '导出模块单测补齐',
        instructions: '为导出功能增加单元测试',
        acceptance: 'npm test 通过',
      };

      expect(duplicateTasks(a, b)).toBe(true);
      expect(duplicateTasks(b, a)).toBe(true);
    });

    it('ignores leading, trailing, and repeated whitespace', () => {
      const a = {
        title: '任务 A',
        instructions: '  检查   src/app.ts\t的错误处理  ',
        acceptance: '  运行   npm run   typecheck  ',
      };
      const b = {
        title: '任务 B',
        instructions: '检查 src/app.ts 的错误处理',
        acceptance: '运行 npm run typecheck',
      };

      expect(duplicateTasks(a, b)).toBe(true);
      expect(duplicateTasks(b, a)).toBe(true);
    });

    it('treats line breaks and blank lines as equivalent whitespace', () => {
      const a = {
        title: '任务 A',
        instructions: '修复 src/app.ts\n补充回归测试',
        acceptance: '运行测试\r\n确认无报错',
      };
      const b = {
        title: '任务 B',
        instructions: '修复 src/app.ts\r\n\r\n补充回归测试',
        acceptance: '运行测试 确认无报错',
      };
      const c = {
        title: '任务 C',
        instructions: '修复 src/app.ts 补充回归测试',
        acceptance: '运行测试\n\n确认无报错',
      };

      expect(duplicateTasks(a, b)).toBe(true);
      expect(duplicateTasks(a, c)).toBe(true);
      expect(duplicateTasks(b, c)).toBe(true);
    });

    it('ignores trailing Chinese and English periods at line ends', () => {
      expect(
        duplicateTasks(
          {
            title: '任务 A',
            instructions: '修复 src/app.ts。',
            acceptance: '所有用例通过。',
          },
          {
            title: '任务 B',
            instructions: '修复 src/app.ts',
            acceptance: '所有用例通过',
          },
        ),
      ).toBe(true);

      expect(
        duplicateTasks(
          {
            title: '任务 A',
            instructions: 'Fix src/app.ts.',
            acceptance: 'Tests pass.',
          },
          {
            title: '任务 B',
            instructions: 'Fix src/app.ts',
            acceptance: 'Tests pass',
          },
        ),
      ).toBe(true);

      expect(
        duplicateTasks(
          {
            title: '任务 A',
            instructions: '修改 src/app.ts。\n补充测试.  ',
            acceptance: '运行测试。。',
          },
          {
            title: '任务 B',
            instructions: '修改 src/app.ts.\n补充测试。',
            acceptance: '运行测试..',
          },
        ),
      ).toBe(true);
    });

    it('treats Unicode NFC-equivalent strings as equal', () => {
      const a = {
        title: '任务 A',
        instructions: '校验 caf\u00e9 与 r\u00e9sum\u00e9 接口',
        acceptance: '覆盖 na\u00efve 路径',
      };
      const b = {
        title: '任务 B',
        instructions: '校验 cafe\u0301 与 re\u0301sume\u0301 接口',
        acceptance: '覆盖 nai\u0308ve 路径',
      };

      expect(duplicateTasks(a, b)).toBe(true);
      expect(duplicateTasks(b, a)).toBe(true);
    });

    it('matches when both tasks omit or have blank acceptance criteria', () => {
      const omittedA = { title: '任务 A', instructions: '整理错误提示' };
      const omittedB = { title: '任务 B', instructions: '整理错误提示' };
      const explicitUndefined = {
        title: '任务 C',
        instructions: '整理错误提示',
        acceptance: undefined,
      };
      const emptyAcceptance = {
        title: '任务 D',
        instructions: '整理错误提示',
        acceptance: '',
      };
      const whitespaceAcceptance = {
        title: '任务 E',
        instructions: '整理错误提示',
        acceptance: '  \t\n  ',
      };

      expect(duplicateTasks(omittedA, omittedB)).toBe(true);
      expect(duplicateTasks(omittedA, explicitUndefined)).toBe(true);
      expect(duplicateTasks(omittedA, emptyAcceptance)).toBe(true);
      expect(duplicateTasks(omittedA, whitespaceAcceptance)).toBe(true);
    });
  });

  describe('negative cases', () => {
    it('does not match when only the title is the same', () => {
      expect(
        duplicateTasks(
          {
            title: '更新配置',
            instructions: '增加超时配置项',
            acceptance: '测试通过',
          },
          {
            title: '更新配置',
            instructions: '移除废弃的日志配置项',
            acceptance: '测试通过',
          },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '修复问题', instructions: '修复登录跳转' },
          { title: '修复问题', instructions: '修复登出清理' },
        ),
      ).toBe(false);
    });

    it('does not match when only the target files are the same', () => {
      const a = {
        title: '任务 A',
        files: ['src/core/lead.ts'],
        instructions: '调整 src/core/lead.ts 的日志措辞',
        acceptance: '构建通过',
      };
      const b = {
        title: '任务 B',
        files: ['src/core/lead.ts'],
        instructions: '为 src/core/lead.ts 增加超时保护',
        acceptance: '构建通过',
      };

      expect(duplicateTasks(a, b)).toBe(false);
      expect(duplicateTasks(b, a)).toBe(false);
    });

    it('does not match when acceptance criteria differ', () => {
      expect(
        duplicateTasks(
          {
            title: '任务 A',
            instructions: '增加输入校验',
            acceptance: '仅运行单元测试',
          },
          {
            title: '任务 A',
            instructions: '增加输入校验',
            acceptance: '运行单元测试和构建',
          },
        ),
      ).toBe(false);
    });

    it('does not match when only one task lacks non-empty acceptance criteria', () => {
      const withAcceptance = {
        title: '任务 A',
        instructions: '补充文档说明',
        acceptance: '链接检查通过',
      };
      const missingAcceptance = {
        title: '任务 B',
        instructions: '补充文档说明',
      };
      const emptyAcceptance = {
        title: '任务 C',
        instructions: '补充文档说明',
        acceptance: '',
      };
      const whitespaceAcceptance = {
        title: '任务 D',
        instructions: '补充文档说明',
        acceptance: '   \n\t',
      };

      expect(duplicateTasks(withAcceptance, missingAcceptance)).toBe(false);
      expect(duplicateTasks(missingAcceptance, withAcceptance)).toBe(false);
      expect(duplicateTasks(withAcceptance, emptyAcceptance)).toBe(false);
      expect(duplicateTasks(withAcceptance, whitespaceAcceptance)).toBe(false);
    });

    it('does not match empty instructions', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '', acceptance: '测试通过' },
          { title: '任务 A', instructions: '', acceptance: '测试通过' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '' },
          { title: '任务 A', instructions: '补充测试' },
        ),
      ).toBe(false);
    });

    it('does not match whitespace-only instructions', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '   ', acceptance: '测试通过' },
          { title: '任务 A', instructions: '   ', acceptance: '测试通过' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '\t\n  ' },
          { title: '任务 B', instructions: '\r\n' },
        ),
      ).toBe(false);
    });

    it('preserves English letter case differences', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: 'Run Build', acceptance: 'Pass' },
          { title: '任务 B', instructions: 'run build', acceptance: 'Pass' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: 'Run build', acceptance: 'Pass' },
          { title: '任务 B', instructions: 'Run build', acceptance: 'pass' },
        ),
      ).toBe(false);
    });

    it('distinguishes file path differences', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '修改 src/core/lead.ts' },
          { title: '任务 B', instructions: '修改 src/core/plan.ts' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '修改 ./src/core/lead.ts' },
          { title: '任务 B', instructions: '修改 src/core/lead.ts' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '检查模块', acceptance: '仅修改 src/a.ts' },
          { title: '任务 B', instructions: '检查模块', acceptance: '仅修改 src/b.ts' },
        ),
      ).toBe(false);
    });

    it('distinguishes numeric differences', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '将重试次数设为 3 次' },
          { title: '任务 B', instructions: '将重试次数设为 5 次' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '将超时设为 3000ms' },
          { title: '任务 B', instructions: '将超时设为 30000ms' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '补充测试', acceptance: '至少 2 个用例' },
          { title: '任务 B', instructions: '补充测试', acceptance: '至少 3 个用例' },
        ),
      ).toBe(false);
    });

    it('distinguishes negation differences', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '允许修改配置' },
          { title: '任务 B', instructions: '不允许修改配置' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '跳过联网检查' },
          { title: '任务 B', instructions: '不要跳过联网检查' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: 'run integration tests' },
          { title: '任务 B', instructions: 'do not run integration tests' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '整理改动', acceptance: '需要运行构建' },
          { title: '任务 B', instructions: '整理改动', acceptance: '不需要运行构建' },
        ),
      ).toBe(false);
    });

    it('keeps non-line-ending periods significant', () => {
      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '先检查。再修复' },
          { title: '任务 B', instructions: '先检查 再修复' },
        ),
      ).toBe(false);

      expect(
        duplicateTasks(
          { title: '任务 A', instructions: '检查 foo.bar 配置' },
          { title: '任务 B', instructions: '检查 foo bar 配置' },
        ),
      ).toBe(false);
    });
  });

  it('does not mutate input task objects', () => {
    const a = {
      title: '任务 A',
      instructions: '  修复问题。\n补充测试。 ',
      acceptance: '  通过. ',
    };
    const b = {
      title: '任务 B',
      instructions: '修复问题 补充测试',
      acceptance: '通过',
    };
    const beforeA = structuredClone(a);
    const beforeB = structuredClone(b);

    expect(duplicateTasks(a, b)).toBe(true);
    expect(a).toEqual(beforeA);
    expect(b).toEqual(beforeB);
  });
});
