import { client } from "./setup";

describe("Event listeners", () => {
  it("supports once and handleEvent", async () => {
    const result = await client.eval(({ gpu }) =>
      gpu
        .requestAdapter()
        .then((adapter) => adapter!.requestDevice())
        .then((device) => {
          const calls: string[] = [];
          const target = {
            handleEvent(this: unknown, event: Event) {
              calls.push(`object ${this === target} ${event.type}`);
            },
          };
          const removed = { handleEvent: () => calls.push("removed") };
          const add = device.addEventListener.bind(device) as (
            type: string,
            listener: unknown,
            options?: unknown,
          ) => void;
          const remove = device.removeEventListener.bind(device) as (
            type: string,
            listener: unknown,
          ) => void;
          add("uncapturederror", () => calls.push("once"), { once: true });
          add("uncapturederror", () => calls.push("function"), {
            once: false,
          });
          add("uncapturederror", target);
          // A listener is added once, whatever its kind.
          add("uncapturederror", target);
          add("uncapturederror", removed);
          remove("uncapturederror", removed);
          add("uncapturederror", null);
          const nextError = () =>
            new Promise<void>((resolve) => {
              const timeout = setTimeout(resolve, 2000);
              add(
                "uncapturederror",
                () => {
                  clearTimeout(timeout);
                  resolve();
                },
                { once: true },
              );
              device.createBuffer({ size: 4, usage: 0 });
              // Chrome holds the error back until something is submitted.
              device.queue.submit([]);
            });
          return nextError()
            .then(nextError)
            .then(() => {
              device.destroy();
              return calls;
            });
        }),
    );
    expect(result).toEqual([
      "once",
      "function",
      "object true uncapturederror",
      "function",
      "object true uncapturederror",
    ]);
  });
});
