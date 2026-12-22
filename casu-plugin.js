/** vendored casu plug-in for casu-dl: declares local facts only; casu declares policy/gates. */
export default {
  "project": "casu-dl",
  "type": "system",
  "tier": "personal-canonical",
  "traits": [],
  "workpaths": ["doctor-core", "deploy-routes"],
  "kb": ["deploy", "manifest"],
  "doctorChecks": ["index", "docs", "tests", "plugin", "git-enrollment", "discord-git-logging"],
  "locations": {"index": "index.md", "plugin": "casu-plugin.js", "readme": "README.md"},
  "hosts": {},
  "channels": ["service"],
  "preview_mode": "manual",
  "rollback": "manifest flip in casu-clown toys.d/dl.json back to interim in-process (pre-extraction), or driver redeploy of previous commit"
};
