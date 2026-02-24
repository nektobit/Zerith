import { createBuilder, defineQueries, defineQuery } from "@rocicorp/zero";
import { queryArgsSchemas } from "@zerith/sync-kit";

import { schema } from "./schema";

const zql = createBuilder(schema);

export const namedQueries = defineQueries({
  tasks: {
    list: defineQuery(queryArgsSchemas["tasks.list"], ({ args }) => {
      let query = zql.task.where("deleted", false);

      if (args.status === "open") {
        query = query.where("done", false);
      }
      if (args.status === "done") {
        query = query.where("done", true);
      }

      return query.orderBy("updatedAt", "desc").limit(args.limit);
    }),
    byId: defineQuery(queryArgsSchemas["tasks.byId"], ({ args }) => {
      return zql.task.where("id", args.id).where("deleted", false).one();
    }),
  },
});
