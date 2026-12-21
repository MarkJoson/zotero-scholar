(function (S) {
  "use strict";
  const core = S.core;
  const read = () => Services.prefs.getStringPref(core.CONFIG_PREF, "{}");

  S.access = {
    localOnly: () => core.readLocalOnly(read()),
    check(url, enabled = false) {
      const local = !enabled && S.access.localOnly();
      return core.checkAccess(url, local, enabled);
    }
  };
  S.endpoint = (value, local = false) => core.endpoint(value, local);
  S.ocProvider = (url, protocol = "chat") => core.ocProvider(url, protocol);
  S.config = () => core.config(read(),
    endpoints => S.credentials.read(endpoints));
  S.indexModels = (win, ep, secret, signal) => core.indexModels({
    network: win, endpoint: ep, apiKey: secret, signal,
    localOnly: S.access.localOnly()
  });

  S.editConfig = () => {
    const original = read();
    const state = core.readPreferences(original);
    const secrets = S.credentials.edit(state.endpoints);
    function assertCurrent() {
      if (read() !== original) throw Error("设置已在其他窗口更改，请重新打开设置。");
    }
    return {
      state, values: secrets.values, unavailable: secrets.unavailable,
      async save(next) {
        assertCurrent();
        const json = JSON.stringify(next);
        await secrets.save(next.endpoints, () => {
          assertCurrent();
          Services.prefs.setStringPref(core.CONFIG_PREF, json);
        });
      }
    };
  };
})(Scholar);
