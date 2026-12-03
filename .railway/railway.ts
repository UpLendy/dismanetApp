import { defineRailway, github, project, service } from "railway/iac";
// This repository manages only its own resources in the environment. Other
// repositories export their own partial name.
// See https://docs.railway.com/infrastructure-as-code#multi-repo-projects
export const partial = "dismanetApp";
export default defineRailway(() => {
  const dismanetApp = service("dismanetApp", {
    source: github("UpLendy/dismanetApp", { branch: "main", checkSuites: false }),
    build: { buildEnvironment: "V3", builder: "DOCKERFILE", dockerfilePath: "apps/api/Dockerfile" },
    healthcheck: "/salud",
    healthcheckTimeout: 100,
    replicas: { "sfo": 1 },
    networking: { privateNetworkEndpoint: "dismanetapp" },
  });

  return project("virtuous-stillness", {
    variables: { managed: false },
    resources: [dismanetApp],
  });
});
