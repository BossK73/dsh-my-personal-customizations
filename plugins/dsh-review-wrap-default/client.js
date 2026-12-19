window.__ModuleLoader__.load({
  id: '@local/dsh-review-wrap-default',
  factory() {
    return {
      apply(ctx) {
        ctx.effect(() => {
          if (typeof document === 'undefined') return;
          const seen = new WeakSet();
          const enableNew = () => {
            const buttons = document.querySelectorAll('[data-changes-review] [data-review-tool="wrap"][aria-pressed="false"]');
            for (const button of buttons) {
              if (seen.has(button)) continue;
              seen.add(button);
              button.click();
            }
          };
          const observer = new MutationObserver(enableNew);
          observer.observe(document.documentElement, { childList: true, subtree: true });
          enableNew();
          return () => observer.disconnect();
        }, 'review-wrap-default: enable wrap for new change-review tabs');
      },
    };
  },
});
