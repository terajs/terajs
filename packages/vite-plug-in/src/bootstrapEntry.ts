const APP_BOOTSTRAP_VIRTUAL_ID = "virtual:terajs-bootstrap";
const RESOLVED_APP_BOOTSTRAP_VIRTUAL_ID = `\0${APP_BOOTSTRAP_VIRTUAL_ID}`;
const DEV_APP_BOOTSTRAP_MODULE_PATH = `/@id/__x00__${APP_BOOTSTRAP_VIRTUAL_ID}`;

function generateAppBootstrapModule(appVirtualId: string): string {
  return [
    `import { bootstrapTerajsApp } from "${appVirtualId}";`,
    "bootstrapTerajsApp();"
  ].join("\n");
}

export {
  APP_BOOTSTRAP_VIRTUAL_ID,
  RESOLVED_APP_BOOTSTRAP_VIRTUAL_ID,
  DEV_APP_BOOTSTRAP_MODULE_PATH,
  generateAppBootstrapModule
};
