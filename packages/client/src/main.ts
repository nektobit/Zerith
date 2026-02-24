import { createApp } from "vue";

import App from "./app/App.vue";
import { createZeroClient, installZero } from "./framework/zero-vue";

const zero = createZeroClient({
  userID: import.meta.env.VITE_USER_ID ?? "anon",
  cacheURL: import.meta.env.VITE_ZERO_CACHE_URL ?? "http://localhost:4848",
  queryURL: import.meta.env.VITE_QUERY_URL ?? "http://localhost:3000/zero/query",
  mutateURL: import.meta.env.VITE_MUTATE_URL ?? "http://localhost:3000/zero/mutate",
});

const app = createApp(App);
installZero(app, zero);
app.mount("#app");

window.addEventListener("beforeunload", () => {
  void zero.close();
});
