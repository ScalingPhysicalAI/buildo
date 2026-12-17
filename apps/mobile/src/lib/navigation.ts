import { router, type Href } from "expo-router";

/**
 * Back to whichever screen opened this one (a tab, a skill, ...). With no
 * history (opened from a notification or a cold start) go to `fallback`
 * instead of doing nothing.
 */
export function goBack(fallback: Href = "/train") {
  if (router.canGoBack()) router.back();
  else router.replace(fallback);
}
