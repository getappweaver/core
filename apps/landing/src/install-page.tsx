import { render } from 'solid-js/web';

import { AppWeaverInstallBlock } from './appweaver-install-block';
import './styles.css';

const commands = document.getElementById('install-commands');

if (commands) render(() => <AppWeaverInstallBlock title={null} />, commands);
