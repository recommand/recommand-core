import { describe, expect, test } from 'bun:test';
import { applicableOnboardingSteps, awaitsPlaygroundAnswer } from '../lib/onboarding-step-filters';

const steps = [
  { id: 'plan', order: 20, scope: 'team' as const, skipInPlayground: true },
  { id: 'company', order: 10, scope: 'team' as const },
  { id: 'profile', scope: 'user' as const },
];

describe('applicableOnboardingSteps', () => {
  test('keeps every step, in order, for a team that is not a playground', () => {
    expect(applicableOnboardingSteps(steps, false).map(({ id }) => id)).toEqual(['profile', 'company', 'plan']);
  });

  test('leaves out the steps skipped in a playground', () => {
    expect(applicableOnboardingSteps(steps, true).map(({ id }) => id)).toEqual(['profile', 'company']);
  });

  test('leaves them out until the team is known not to be a playground', () => {
    expect(applicableOnboardingSteps(steps, 'unknown').map(({ id }) => id)).toEqual(['profile', 'company']);
  });
});

describe('awaitsPlaygroundAnswer', () => {
  test('waits while a step skipped in a playground is still to do', () => {
    expect(awaitsPlaygroundAnswer(steps, 'unknown', [], 'team_1')).toBe(true);
  });

  test('does not wait once the team completed those steps', () => {
    expect(awaitsPlaygroundAnswer(steps, 'unknown', [{ stepId: 'plan', teamId: 'team_1' }], 'team_1')).toBe(false);
  });

  test('waits when only another team completed them', () => {
    expect(awaitsPlaygroundAnswer(steps, 'unknown', [{ stepId: 'plan', teamId: 'team_2' }], 'team_1')).toBe(true);
  });

  test('does not wait once the answer is there', () => {
    expect(awaitsPlaygroundAnswer(steps, true, [], 'team_1')).toBe(false);
    expect(awaitsPlaygroundAnswer(steps, false, [], 'team_1')).toBe(false);
  });
});
