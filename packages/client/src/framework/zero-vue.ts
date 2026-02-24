import {
  type QueryOrQueryRequest,
  type TypedView,
  Zero,
} from "@rocicorp/zero";
import {
  App,
  inject,
  onBeforeUnmount,
  readonly,
  ref,
  toValue,
  type InjectionKey,
  type MaybeRefOrGetter,
  type Ref,
  watch,
} from "vue";

import { schema, type Schema } from "../zero/schema";
import { namedMutators } from "../zero/mutators";

export interface FrameworkContext {
  userId: string;
}

export type AppZero = Zero<Schema, undefined, FrameworkContext>;

const ZERO_KEY: InjectionKey<AppZero> = Symbol("zerith.zero");

export interface CreateZeroClientOptions {
  userID: string;
  cacheURL: string;
  queryURL: string;
  mutateURL: string;
}

export function createZeroClient(options: CreateZeroClientOptions): AppZero {
  return new Zero({
    userID: options.userID,
    cacheURL: options.cacheURL,
    queryURL: options.queryURL,
    mutateURL: options.mutateURL,
    schema,
    mutators: namedMutators,
    context: {
      userId: options.userID,
    },
    storageKey: "zerith-framework",
    logLevel: "error",
  });
}

export function installZero(app: App, zero: AppZero): void {
  app.provide(ZERO_KEY, zero);
}

export function useZero(): AppZero {
  const zero = inject(ZERO_KEY);
  if (!zero) {
    throw new Error("Zero client is not installed");
  }
  return zero;
}

export interface ZeroQueryState<T> {
  data: Readonly<Ref<T>>;
  status: Readonly<Ref<"idle" | "loading" | "ready" | "error">>;
  error: Readonly<Ref<string | null>>;
  refresh: () => void;
}

export function useZeroQuery<T>(
  querySource: MaybeRefOrGetter<QueryOrQueryRequest<any, any, any, Schema, any, FrameworkContext> | null>,
): ZeroQueryState<T | null> {
  const zero = useZero();
  const data = ref<T | null>(null);
  const status = ref<"idle" | "loading" | "ready" | "error">("idle");
  const error = ref<string | null>(null);

  let currentView: TypedView<T | null> | null = null;
  let unsubscribe: (() => void) | null = null;

  const toFreshReference = <TData>(value: TData): TData => {
    if (Array.isArray(value)) {
      return [...value] as TData;
    }
    if (value && typeof value === "object") {
      return { ...(value as Record<string, unknown>) } as TData;
    }
    return value;
  };

  const mountView = () => {
    if (unsubscribe) {
      unsubscribe();
      unsubscribe = null;
    }
    if (currentView) {
      currentView.destroy();
      currentView = null;
    }

    status.value = "loading";
    error.value = null;

    const query = toValue(querySource);
    if (!query) {
      status.value = "idle";
      data.value = null;
      return;
    }

    currentView = zero.materialize(query as never) as TypedView<T | null>;

    data.value = toFreshReference(currentView.data);
    status.value = "ready";

    unsubscribe = currentView.addListener((nextData, resultType, queryError) => {
      data.value = toFreshReference(nextData as T);
      if (resultType === "error") {
        status.value = "error";
        error.value = queryError?.message ?? "Unknown query error";
      } else {
        status.value = "ready";
      }
    });
  };

  watch(
    () => toValue(querySource),
    () => {
      mountView();
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    if (unsubscribe) {
      unsubscribe();
    }
    if (currentView) {
      currentView.destroy();
    }
  });

  return {
    data: readonly(data) as Readonly<Ref<T | null>>,
    status: readonly(status),
    error: readonly(error),
    refresh: mountView,
  };
}
