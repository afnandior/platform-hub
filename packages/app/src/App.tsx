import { createApp } from '@backstage/frontend-defaults';
import catalogPlugin from '@backstage/plugin-catalog/alpha';
import jenkinsPlugin from '@backstage-community/plugin-jenkins/alpha';
import { navModule } from './modules/nav';
import { homeModule } from './modules/home';

export default createApp({
  features: [catalogPlugin, jenkinsPlugin, navModule, homeModule],
});
