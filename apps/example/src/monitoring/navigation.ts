import type { NavigationState } from "@react-navigation/native";
import { createNavigationContainerRef } from "@react-navigation/native";

import type { Routes } from "../Route";

export const navigationRef = createNavigationContainerRef<Routes>();

type State = NavigationState | undefined;

/** The routes in focus, from the root to the deepest one. */
export const focusedRoutes = () => {
  const routes: NavigationState["routes"] = [];
  let state = navigationRef.isReady()
    ? (navigationRef.getRootState() as State)
    : undefined;
  while (state) {
    const route = state.routes[state.index];
    routes.push(route);
    state = route.state as State;
  }
  return routes;
};

/** The screen in focus: "Cube", or "ThreeJS.Cube" for a nested one. */
export const currentScreen = () =>
  focusedRoutes()
    .map(({ name }) => name)
    .join(".") || undefined;

/** The keys of the routes that are mounted, nested ones included. */
export const mountedRoutes = () => {
  const keys = new Set<string>();
  const visit = (state: State) =>
    state?.routes.forEach((route) => {
      keys.add(route.key);
      visit(route.state as State);
    });
  visit(navigationRef.getRootState() as State);
  return keys;
};

/** Whether the app is on its tests, which make the GPU fail on purpose. */
export const isTesting = () =>
  navigationRef.isReady() &&
  !!navigationRef
    .getRootState()
    ?.routes.some(({ name }) => name === "Tests" || name === "Diagnostics");
