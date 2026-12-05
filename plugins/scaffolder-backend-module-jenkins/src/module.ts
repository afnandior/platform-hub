import {
  coreServices,
  createBackendModule,
} from '@backstage/backend-plugin-api';

import {
  createTemplateAction,
  scaffolderActionsExtensionPoint,
} from '@backstage/plugin-scaffolder-node';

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
  <properties/>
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

        actions.addActions(jenkinsAction);
      },
    });
  },
});