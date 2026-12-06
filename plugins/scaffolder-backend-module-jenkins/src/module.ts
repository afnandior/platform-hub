
import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';

import {
  createTemplateAction,
  scaffolderActionsExtensionPoint,
} from '@backstage/plugin-scaffolder-node';

import {
  ScmIntegrations,
  DefaultGithubCredentialsProvider,
} from '@backstage/integration';

export const scaffolderModuleJenkins = createBackendModule({
  pluginId: 'scaffolder',
  moduleId: 'jenkins',

  register(reg) {
    reg.registerInit({
      deps: {
        actions: scaffolderActionsExtensionPoint,
        config: coreServices.rootConfig,
        logger: coreServices.logger,
      },

      async init({ actions, config, logger }) {
        // GitHub credentials provider
        const integrations = ScmIntegrations.fromConfig(config);
        const githubCredentials =
          DefaultGithubCredentialsProvider.fromIntegrations(integrations);

        // GitHub branch creation action
        const githubBranchAction = createTemplateAction({
          id: 'github:create-branch',
          description: 'Create a GitHub branch from a source branch',

          schema: {
            input: {
              repoUrl: (z) => z.string().url(),
              branchName: (z) => z.string().min(1),
              sourceBranch: (z) => z.string().default('main'),
            },
            output: {
              branchUrl: (z) => z.string(),
              commitSha: (z) => z.string(),
            },
          },

          async handler(ctx) {
            const { repoUrl, branchName, sourceBranch } = ctx.input;

            const parsedUrl = new URL(repoUrl);

            if (parsedUrl.hostname !== 'github.com') {
              throw new Error('Only github.com repositories are supported');
            }

            const parts = parsedUrl.pathname
              .split('/')
              .filter(Boolean);

            if (parts.length !== 2) {
              throw new Error('Invalid GitHub repository URL');
            }

            const owner = parts[0];
            const repo = parts[1].replace(/\.git$/, '');

            const credentials = await githubCredentials.getCredentials({
              url: repoUrl,
            });

            const authHeaders = {
              ...(credentials.headers ?? {}),
              ...(credentials.token && !credentials.headers?.Authorization
                ? { Authorization: `Bearer ${credentials.token}` }
                : {}),
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'Content-Type': 'application/json',
            };

            if (!credentials.token && !credentials.headers?.Authorization) {
              throw new Error('GitHub credentials are missing');
            }

            const apiUrl =
              `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

            // Check whether target branch already exists
            const encodedTargetBranch = branchName
              .split('/')
              .map(encodeURIComponent)
              .join('/');

            const targetResponse = await fetch(
              `${apiUrl}/git/ref/heads/${encodedTargetBranch}`,
              { headers: authHeaders },
            );

            if (targetResponse.ok) {
              const targetData = (await targetResponse.json()) as {
                object: { sha: string };
              };

              const branchUrl =
                `https://github.com/${owner}/${repo}/tree/${branchName}`;

              ctx.output('branchUrl', branchUrl);
              ctx.output('commitSha', targetData.object.sha);

              logger.info(`GitHub branch already exists: ${branchName}`);
              return;
            }

            if (targetResponse.status !== 404) {
              throw new Error(
                `Failed to check target branch: HTTP ${targetResponse.status}`,
              );
            }

            // Get source branch commit
            const encodedSourceBranch = sourceBranch
              .split('/')
              .map(encodeURIComponent)
              .join('/');

            const sourceResponse = await fetch(
              `${apiUrl}/git/ref/heads/${encodedSourceBranch}`,
              {
                headers: authHeaders,
              },
            );

            if (!sourceResponse.ok) {
              throw new Error(
                `Failed to get source branch: HTTP ${sourceResponse.status} - ${await sourceResponse.text()}`,
              );
            }

            const sourceData = (await sourceResponse.json()) as {
              object: { sha: string };
            };

            const commitSha = sourceData.object.sha;

            // Create target branch
            const createResponse = await fetch(`${apiUrl}/git/refs`, {
              method: 'POST',
              headers: authHeaders,
              body: JSON.stringify({
                ref: `refs/heads/${branchName}`,
                sha: commitSha,
              }),
            });

            if (!createResponse.ok) {
              throw new Error(
                `Failed to create branch: HTTP ${createResponse.status} - ${await createResponse.text()}`,
              );
            }

            const branchUrl =
              `https://github.com/${owner}/${repo}/tree/${branchName}`;

            ctx.output('branchUrl', branchUrl);
            ctx.output('commitSha', commitSha);

            logger.info(`Created GitHub branch: ${branchName}`);
          },
        });

        // Existing Jenkins action
        const jenkinsAction = createTemplateAction({
          id: 'jenkins:create-job',
          description: 'Create a Jenkins Pipeline job',

          schema: {
            input: {
              jobName: (z) => z.string().min(1),
              repoUrl: (z) => z.string().url(),
              branch: (z) => z.string().default('main'),
            },
            output: {
              jobUrl: (z) => z.string(),
            },
          },

          async handler(ctx) {
            const baseUrl = config.getString('jenkins.baseUrl');
            const username = config.getString('jenkins.username');
            const apiToken = config.getString('jenkins.apiKey');

            const { jobName, repoUrl, branch } = ctx.input;

            const xml = `<?xml version="1.1" encoding="UTF-8"?>
<flow-definition plugin="workflow-job">
  <description>Created by Backstage</description>
  <keepDependencies>false</keepDependencies>
  <properties>
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
        <hudson.model.StringParameterDefinition>
          <name>TARGET_ENV</name>
          <description>Deployment environment selected in Backstage</description>
          <defaultValue>${branch}</defaultValue>
          <trim>true</trim>
        </hudson.model.StringParameterDefinition>
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>
  </properties>
  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps">
    <scm class="hudson.plugins.git.GitSCM" plugin="git">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>${repoUrl}</url>
          <credentialsId>github-credentials</credentialsId>
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>*/${branch}</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
      <doGenerateSubmoduleConfigurations>false</doGenerateSubmoduleConfigurations>
      <submoduleCfg class="list"/>
      <extensions/>
    </scm>
    <scriptPath>Jenkinsfile</scriptPath>
    <lightweight>true</lightweight>
  </definition>
  <disabled>false</disabled>
</flow-definition>`;

            const auth = Buffer.from(
              `${username}:${apiToken}`,
            ).toString('base64');

            const response = await fetch(
              `${baseUrl}/createItem?name=${encodeURIComponent(jobName)}`,
              {
                method: 'POST',
                headers: {
                  Authorization: `Basic ${auth}`,
                  'Content-Type': 'application/xml',
                },
                body: xml,
              },
            );

            if (!response.ok) {
              throw new Error(
                `Jenkins job creation failed: HTTP ${response.status}`,
              );
            }

            const jobUrl = `${baseUrl}/job/${encodeURIComponent(jobName)}`;

            ctx.output('jobUrl', jobUrl);
            logger.info(`Created Jenkins job: ${jobName}`);
          },
        });


        // Register service environments in the central GitOps repository
        const gitopsRegistrationAction = createTemplateAction({
          id: 'platform:register-gitops',
          description: 'Create a GitOps registration PR in platform-hub',

          schema: {
            input: {
              serviceName: (z) => z.string().min(1),
              appRepoUrl: (z) => z.string().url(),
              centralRepoUrl: (z) => z.string().url(),
              environments: (z) => z.array(z.enum([
                'dev', 'test', 'uat', 'loadtest', 'production'
              ])).min(1),
            },
            output: {
              pullRequestUrl: (z) => z.string(),
              branchName: (z) => z.string(),
            },
          },

          async handler(ctx) {
            const {
              serviceName,
              appRepoUrl,
              centralRepoUrl,
              environments,
            } = ctx.input;

            const parsed = new URL(centralRepoUrl);
            if (parsed.hostname !== 'github.com') {
              throw new Error('Only github.com repositories are supported');
            }

            const parts = parsed.pathname.split('/').filter(Boolean);
            if (parts.length !== 2) {
              throw new Error('Invalid central GitHub repository URL');
            }

            const owner = parts[0];
            const repo = parts[1].replace(/\.git$/, '');
            const credentials = await githubCredentials.getCredentials({
              url: centralRepoUrl,
            });

            const headers = {
              ...(credentials.headers ?? {}),
              ...(credentials.token && !credentials.headers?.Authorization
                ? { Authorization: `Bearer ${credentials.token}` }
                : {}),
              Accept: 'application/vnd.github+json',
              'X-GitHub-Api-Version': '2022-11-28',
              'Content-Type': 'application/json',
            };

            if (!credentials.token && !credentials.headers?.Authorization) {
              throw new Error('GitHub credentials are missing for platform-hub');
            }

            const api = `https://api.github.com/repos/${owner}/${repo}`;
            const branchName =
              `platform/register-${serviceName}-${Date.now()}`;

            const mainResponse = await fetch(
              `${api}/git/ref/heads/main`,
              { headers },
            );

            if (!mainResponse.ok) {
              throw new Error(
                `Could not read platform-hub main: HTTP ${mainResponse.status} - ${await mainResponse.text()}`,
              );
            }

            const mainData = await mainResponse.json() as {
              object: { sha: string };
            };

            const branchResponse = await fetch(`${api}/git/refs`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                ref: `refs/heads/${branchName}`,
                sha: mainData.object.sha,
              }),
            });

            if (!branchResponse.ok) {
              throw new Error(
                `Could not create GitOps branch: HTTP ${branchResponse.status} - ${await branchResponse.text()}`,
              );
            }

            for (const environment of environments) {
              const appName = `${serviceName}-${environment}`;
              const registration = {
                appName,
                repoURL: appRepoUrl,
                targetRevision: 'main',
                manifestPath: `k8s/overlays/${environment}`,
                namespace: `${serviceName}-${environment}`,
              };

              const filePath = `argocd/apps/${appName}.json`;
              const content = Buffer.from(
                `${JSON.stringify(registration, null, 2)}\n`,
              ).toString('base64');

              const fileResponse = await fetch(
                `${api}/contents/${filePath}`,
                {
                  method: 'PUT',
                  headers,
                  body: JSON.stringify({
                    message: `Register ${appName} in GitOps`,
                    content,
                    branch: branchName,
                  }),
                },
              );

              if (!fileResponse.ok) {
                throw new Error(
                  `Could not create ${filePath}: HTTP ${fileResponse.status} - ${await fileResponse.text()}`,
                );
              }
            }

            const prResponse = await fetch(`${api}/pulls`, {
              method: 'POST',
              headers,
              body: JSON.stringify({
                title: `Register ${serviceName} in GitOps`,
                head: branchName,
                base: 'main',
                body: `Register ${serviceName} environments in the central GitOps repository.`,
              }),
            });

            if (!prResponse.ok) {
              throw new Error(
                `Could not create GitOps PR: HTTP ${prResponse.status} - ${await prResponse.text()}`,
              );
            }

            const prData = await prResponse.json() as { html_url: string };

            ctx.output('pullRequestUrl', prData.html_url);
            ctx.output('branchName', branchName);
            logger.info(`Created GitOps registration PR: ${prData.html_url}`);
          },
        });

        actions.addActions(githubBranchAction, jenkinsAction, gitopsRegistrationAction);
      },
    });
  },
});
