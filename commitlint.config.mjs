export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    "scope-empty": [2, "never"],
    "scope-enum": [
      2,
      "always",
      [
        "backend",
        "web-pwa",
        "browser-extension",
        "windows-agent",
        "android-agent",
        "shared-types",
        "catalog",
        "infra",
        "ci",
        "docs",
        "security",
        "repo",
        "release",
        "deps",
      ],
    ],
  },
};
