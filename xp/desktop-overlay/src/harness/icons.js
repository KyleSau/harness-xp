// Icon names used in apps.json, drawn from the icon set that ships with the desktop.
import run from 'assets/windowsIcons/743(32x32).png';
import control from 'assets/windowsIcons/300(32x32).png';
import folder from 'assets/windowsIcons/308(32x32).png';
import chat from 'assets/windowsIcons/msn.png';
import help from 'assets/windowsIcons/747(32x32).png';
import computer from 'assets/windowsIcons/676(32x32).png';
import taskmgr from 'assets/harness/taskmgr.png';

const map = { taskmgr, run, control, folder, chat, help, computer };

export const iconFor = name => map[name] || folder;
export default map;
