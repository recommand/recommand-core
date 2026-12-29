import { create } from "zustand";
import { onUnauthorized, rc } from "@recommand/lib/client";
import type { Auth } from "@core/api/auth";
import { stringifyActionFailure } from "@recommand/lib/utils";
import type { UserWithoutPassword } from "@core/data/users";
import type { Team } from "@core/data/teams";
import type { CompletedOnboardingStep } from "@core/data/onboarding";
import { preferredLanguageHeaders } from "@core/lib/preferred-language";
import { redirectIfSessionExpired, rememberSignOut } from "@core/lib/auth-session-expiry";
import type { PendingLogin } from "@core/lib/sign-in";

type MinimalCompletedOnboardingStep = Pick<
  CompletedOnboardingStep,
  "stepId" | "userId" | "teamId"
>;

interface UserState {
  user: UserWithoutPassword | null;
  completedOnboardingSteps: MinimalCompletedOnboardingStep[];
  addCompletedOnboardingStep: (step: MinimalCompletedOnboardingStep) => void;
  isLoading: boolean;
  error: string | null;
  /** Signs in with a password. For a user with two-factor authentication, returns what they have to finish signing in with. */
  login: (email: string, password: string) => Promise<PendingLogin | null>;
  /** The user chooses how to log in once their email address is confirmed. */
  signup: (email: string) => Promise<any>;
  logout: () => Promise<void>;
  clearError: () => void;
  fetchUser: () => Promise<void>;

  teams: Team[];
  teamsAreLoaded: boolean;
  fetchTeams: () => Promise<void>;
  activeTeam: Team | null;
  setActiveTeam: (team: Team | string | null) => void;
  removeTeam: (teamId: string) => void;

  // Permissions per team (keyed by teamId)
  teamPermissions: Record<string, string[]>;
  // The names of the roles the user holds, per team
  teamRoleNames: Record<string, string[]>;
  globalPermissions: string[];

  hasPasskey: boolean;
  /** False for a user who logs in with a passkey only, or who still has to choose how to log in. */
  hasPassword: boolean;
  twoFactorEnabled: boolean;

  // Feature flags from server
  features: { s3Enabled: boolean; teamLogoEnabled: boolean };
}

const client = rc<Auth>("core");

const ACTIVE_TEAM_STORAGE_KEY = "recommand-active-team-id";

function getStoredActiveTeamId(): string | null {
  try {
    return localStorage.getItem(ACTIVE_TEAM_STORAGE_KEY);
  } catch {
    return null;
  }
}

function setStoredActiveTeamId(teamId: string | null): void {
  try {
    if (teamId) {
      localStorage.setItem(ACTIVE_TEAM_STORAGE_KEY, teamId);
    } else {
      localStorage.removeItem(ACTIVE_TEAM_STORAGE_KEY);
    }
  } catch {
    // Ignore localStorage errors
  }
}

/**
 * The team to show among the user's own teams: the one already active, else the one
 * remembered in this browser, else the first. A team the user is no longer a member
 * of, or one remembered from another user, is never kept, and the remembered id
 * follows the choice so a stale one does not come back on the next load.
 */
function resolveActiveTeam(teams: Team[], current: Team | null): Team | null {
  const storedTeamId = getStoredActiveTeamId();
  const resolved =
    (current && teams.find((team) => team.id === current.id)) ||
    (storedTeamId && teams.find((team) => team.id === storedTeamId)) ||
    teams[0] ||
    null;
  if (resolved?.id !== storedTeamId) {
    setStoredActiveTeamId(resolved?.id ?? null);
  }
  return resolved;
}

function transformUserData(data: any): UserWithoutPassword & {
  teams?: Team[];
  completedOnboardingSteps: MinimalCompletedOnboardingStep[];
  teamPermissions?: Record<string, string[]>;
  teamRoleNames?: Record<string, string[]>;
  globalPermissions?: string[];
} {
  return {
    ...data,
    createdAt: new Date(data.createdAt),
    updatedAt: new Date(data.updatedAt),
    teams: data.teams?.map((team: any) => ({
      ...team,
      createdAt: new Date(team.createdAt),
    })),
    completedOnboardingSteps: data.completedOnboardingSteps,
    teamPermissions: data.teamPermissions,
    teamRoleNames: data.teamRoleNames,
    globalPermissions: data.globalPermissions,
  };
}

export const useUserStore = create<UserState>((set, get) => ({
  user: null,
  completedOnboardingSteps: [],
  addCompletedOnboardingStep: (step: MinimalCompletedOnboardingStep) => {
    set((state) => ({
      completedOnboardingSteps: [...state.completedOnboardingSteps, step],
    }));
  },
  isLoading: true,
  error: null,
  teams: [],
  teamsAreLoaded: false,
  activeTeam: null,
  teamPermissions: {},
  teamRoleNames: {},
  globalPermissions: [],
  hasPasskey: false,
  hasPassword: true,
  twoFactorEnabled: false,
  features: { s3Enabled: false, teamLogoEnabled: false },

  fetchUser: async () => {
    try {
      const userRes = await client.auth.me.$get();
      const userData = await userRes.json();
      if (userData.success && userData.data) {
        const transformedUser = transformUserData(userData.data);
        rememberSignOut(false);

        set({
          user: transformedUser,
          teams: transformedUser.teams,
          activeTeam: resolveActiveTeam(transformedUser.teams ?? [], get().activeTeam),
          isLoading: false,
          completedOnboardingSteps: transformedUser.completedOnboardingSteps,
          teamPermissions: transformedUser.teamPermissions ?? {},
          teamRoleNames: transformedUser.teamRoleNames ?? {},
          globalPermissions: transformedUser.globalPermissions ?? [],
          hasPasskey: userData.data.hasPasskey ?? false,
          // Absent in the answer of a server from before users could do without one
          hasPassword: userData.data.hasPassword !== false,
          twoFactorEnabled: userData.data.twoFactorEnabled,
          features: (userData.data as any).features ?? { s3Enabled: false, teamLogoEnabled: false },
        });
      } else if (!userData.success) {
        set({
          error: stringifyActionFailure(userData.errors),
          isLoading: false,
        });
        throw new Error(stringifyActionFailure(userData.errors));
      }
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : "An error occurred",
        isLoading: false,
      });
      throw error;
    }
  },

  login: async (email: string, password: string) => {
    try {
      set({ isLoading: true, error: null });
      const res = await client.auth.login.$post(
        { json: { email, password } },
        { headers: preferredLanguageHeaders() }
      );
      const response = await res.json();

      if (response.success) {
        // Use fetchUser to get user data after successful login
        await get().fetchUser();

        return null;
      } else if ("twoFactor" in response) {
        set({ isLoading: false });

        return response.twoFactor as unknown as PendingLogin;
      } else {
        set({
          error: stringifyActionFailure(response.errors),
          isLoading: false,
        });
        throw new Error(stringifyActionFailure(response.errors));
      }
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : "An error occurred",
        isLoading: false,
      });
      throw error;
    }
  },

  signup: async (email: string) => {
    try {
      set({ isLoading: true, error: null });
      // The account is created in the language picked on the sign-up page.
      const res = await client.auth.signup.$post(
        { json: { email } },
        { headers: preferredLanguageHeaders() }
      );
      const response = await res.json();

      if (response.success) {
        // Don't fetch user data - they need to confirm email first
        set({ isLoading: false });
        return response; // Return the response so the form can show the message
      } else {
        set({
          error: stringifyActionFailure(response.errors),
          isLoading: false,
        });
        throw new Error(stringifyActionFailure(response.errors));
      }
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : "An error occurred",
        isLoading: false,
      });
      throw error;
    }
  },

  logout: async () => {
    try {
      set({ isLoading: true, error: null });
      rememberSignOut(true);
      const res = await client.auth.logout.$post();
      const response = await res.json();

      if (response.success) {
        set({
          user: null,
          isLoading: false,
          activeTeam: null,
          teams: [],
          teamPermissions: {},
          teamRoleNames: {},
          globalPermissions: [],
          hasPasskey: false,
  hasPassword: true,
  twoFactorEnabled: false,
        });
        setStoredActiveTeamId(null);
      } else {
        set({
          error: stringifyActionFailure(response.errors),
          isLoading: false,
        });
        throw new Error(stringifyActionFailure(response.errors));
      }
    } catch (error) {
      rememberSignOut(false);
      set({
        error: error instanceof Error ? error.message : "An error occurred",
        isLoading: false,
      });
      throw error;
    }
  },

  clearError: () => {
    set({ error: null });
  },

  fetchTeams: async () => {
    if (!get().user) {
      return;
    }
    const teamsRes = await client.auth.teams.$get();
    const teamsData = await teamsRes.json();
    if (teamsData.success) {
      const transformedTeams = teamsData.data.map((team) => ({
        ...team,
        createdAt: new Date(team.createdAt),
        updatedAt: new Date(team.updatedAt),
      }));
      set({
        teams: transformedTeams,
        teamsAreLoaded: true,
        activeTeam: resolveActiveTeam(transformedTeams, get().activeTeam),
      });
    } else {
      set({
        error: stringifyActionFailure(teamsData.errors),
        isLoading: false,
      });
      throw new Error(stringifyActionFailure(teamsData.errors));
    }
  },

  setActiveTeam: (team: Team | string | null) => {
    if (typeof team === "string") {
      const foundTeam = get().teams.find((t) => t.id === team);
      set({ activeTeam: foundTeam || null });
      setStoredActiveTeamId(foundTeam?.id || null);
    } else {
      if (team) {
        const existingTeam = get().teams.find((t) => t.id === team.id);
        if (!existingTeam) {
          set({
            teams: [...get().teams, team],
            activeTeam: team
          });
        } else {
          set({ activeTeam: team });
        }
      } else {
        set({ activeTeam: team });
      }
      setStoredActiveTeamId(team?.id || null);
    }
  },

  removeTeam: (teamId: string) => {
    set((state) => {
      const newTeams = state.teams.filter((t) => t.id !== teamId);
      return {
        teams: newTeams,
        activeTeam: resolveActiveTeam(newTeams, state.activeTeam),
      };
    });
  },
}));

// A request refused for lack of a session while a user is signed in means the
// session expired or was revoked: send them to sign in again.
onUnauthorized(() => redirectIfSessionExpired(() => useUserStore.getState().user !== null));
