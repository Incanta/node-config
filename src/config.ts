import mergeWith from "lodash.mergewith";
import path from "path";
import fs from "fs";
import { Loader } from "./loader";
import { GetSecretsProvider, SecretsProviderType } from "./secrets/provider";
import { mergeWithCustomizer } from "./merge-customizer";

export interface IConfigOptions {
  configDir?: string;
  configEnv?: string;
  cwd?: string;
  extraDirs?: string[];
}

export interface IConfigSettings {
  defaults?: {
    dir?: string;
    env?: string;
  };
  extraDirs?: string[];
  overridePath?: string;
}

interface ISecret {
  value: string;
  expires: Date;
}

export default class Config {
  private configDir: string = "";
  private configEnv: string = "";
  private configCwd: string = "";
  private extraConfigDirs: string[] = [];
  private overridePath: string | null = null;

  private values: any;
  private normalizedValues: any;
  private customValues: any;

  private envVarConfig: any;

  private secretsToken: {
    value: string;
    expires: Date;
  } | null = null;
  private secretsCache: Record<string, ISecret> = {};

  private initOptions?: IConfigOptions;

  public constructor(options?: IConfigOptions) {
    this.init(options);
  }

  public reload(): void {
    this.init(this.initOptions);
  }

  public init(options?: IConfigOptions): void {
    this.initOptions = options;
    this.values = {};
    this.normalizedValues = {};
    this.customValues = {};
    this.secretsToken = null;
    this.secretsCache = {};
    this.extraConfigDirs = [];

    let defaultConfigDir = "config";
    let defaultConfigEnv = "default";
    this.configCwd = options?.cwd || process.cwd();
    this.overridePath = null;
    if (fs.existsSync(path.join(this.configCwd, "config-settings.json"))) {
      const configSettings: IConfigSettings = JSON.parse(
        fs.readFileSync(
          path.join(this.configCwd, "config-settings.json"),
          "utf-8"
        )
      );

      if (configSettings.defaults) {
        if (configSettings.defaults.dir) {
          defaultConfigDir = configSettings.defaults.dir;
        }

        if (configSettings.defaults.env) {
          defaultConfigEnv = configSettings.defaults.env;
        }
      }

      if (configSettings.extraDirs && Array.isArray(configSettings.extraDirs)) {
        this.extraConfigDirs = configSettings.extraDirs;
      }

      if (configSettings.overridePath) {
        const overridePath = path.resolve(
          this.configCwd,
          configSettings.overridePath
        );
        if (fs.existsSync(overridePath)) {
          this.overridePath = overridePath;
        }
      }
    }

    if (options?.extraDirs && Array.isArray(options.extraDirs)) {
      this.extraConfigDirs = [...this.extraConfigDirs, ...options.extraDirs];
    }

    this.configDir =
      options?.configDir ||
      (process.env["NODE_CONFIG_DIR"] &&
        path.relative(this.configCwd, process.env["NODE_CONFIG_DIR"])) ||
      path.join(this.configCwd, defaultConfigDir);

    this.configEnv =
      options?.configEnv || process.env["NODE_CONFIG_ENV"] || defaultConfigEnv;

    const configEnvDir = this.configEnvDir(this.configEnv);

    const configFolderOptions = Loader.readConfigSettings(
      configEnvDir || path.join(this.configDir, "default")
    );

    const defaultValues = Loader.loadRoot(
      path.join(this.configDir, "default"),
      {
        ...configFolderOptions,
        parentNames: [],
      },
      this
    );

    let envValues: { data: any; loadedNames: string[] } = {
      data: {},
      loadedNames: [],
    };
    if (configEnvDir) {
      envValues = Loader.loadRoot(
        configEnvDir,
        {
          ...configFolderOptions,
          existingObj: defaultValues.data,
        },
        this
      );
    }

    const overrideValues = Loader.loadFile(
      this.overridePath ?? path.join(this.configDir, "override.json"),
      {}
    );

    mergeWith(
      this.values,
      defaultValues.data,
      envValues.data,
      overrideValues,
      mergeWithCustomizer
    );

    const applyBases = (obj: any, currentPath: string[] = []): void => {
      for (const key of Object.keys(obj)) {
        if (key === "incantaConfigBase") {
          const baseName = obj[key];
          const baseValue = obj[baseName];

          for (const objKey in obj) {
            if (objKey !== key && objKey !== baseName) {
              obj[objKey] = mergeWith({}, baseValue, obj[objKey]);
            }
          }
        } else if (typeof obj[key] === "object" && obj[key] !== null) {
          applyBases(obj[key], [...currentPath, key]);
        }
      }
    };

    applyBases(this.values);

    const removeIncantaConfigBase = (obj: any): void => {
      for (const key of Object.keys(obj)) {
        if (key === "incantaConfigBase") {
          delete obj[key];
        } else if (typeof obj[key] === "object" && obj[key] !== null) {
          removeIncantaConfigBase(obj[key]);
        }
      }
    };

    removeIncantaConfigBase(this.values);

    this.values = Loader.convertKebabToCamelCase(
      this.values,
      configFolderOptions
    );

    this.normalizedValues = this.normalizeObject(this.values, []);

    // load the environment variables that are configured to be injected
    // using config-env
    const dirContents = fs.readdirSync(this.configDir, { encoding: "utf-8" });
    this.envVarConfig = {};
    for (const file of dirContents) {
      if (file.startsWith("environment.")) {
        this.envVarConfig = Loader.loadFile(
          path.join(this.configDir, file),
          {}
        );
        break;
      }
    }
  }

  public dir(): string {
    return this.configDir;
  }

  public env(): string {
    return this.configEnv;
  }

  public cwd(): string {
    return this.configCwd;
  }

  public configEnvDir(configEnv: string): string | null {
    if (fs.existsSync(path.join(this.configDir, configEnv))) {
      return path.join(this.configDir, configEnv);
    }

    for (const extraDir of this.extraConfigDirs) {
      const fullExtraDir = path.resolve(this.configCwd, extraDir);
      if (fs.existsSync(path.join(fullExtraDir, configEnv))) {
        return path.join(fullExtraDir, configEnv);
      }
    }

    if (process.env["NODE_CONFIG_SKIP_ENV_WARNING"] !== "true") {
      console.error(
        `\nERROR: Cannot find config environment "${configEnv}" in ${
          this.configDir
        } or configured extra dirs: [${this.extraConfigDirs
          .map((dir) => path.resolve(this.configCwd, dir))
          .join(", ")}].\nThis error is for a **single environment folder**; ` +
          `if you see multiple folders listed in this error, you likely have a typo "parentNames" (i.e. ["parent 1, parent 2"] instead of ["parent 1", "parent 2"]).\n` +
          `We're continuing on with the default environment folder, but this is likely an error for you.\n`
      );
    }

    return null;
  }

  public getConfiguredEnv(): any {
    const extraEnv: any = {};
    const envKeys = Object.keys(this.envVarConfig);

    for (const key of envKeys) {
      const configKey = this.envVarConfig[key];

      const envValue = this.get<any>(configKey);

      extraEnv[key] = `${envValue}`;
    }

    return extraEnv;
  }

  public get<T>(key: string): T {
    const parts = key.split(".");
    return this.getWithParts<T>(parts);
  }

  public getWithParts<T>(keyParts: string[]): T {
    if (keyParts.length === 0) {
      throw new Error("Cannot use an empty key");
    }

    let obj = mergeWith({}, this.normalizedValues, mergeWithCustomizer);

    for (const part of keyParts) {
      // convert to camelCase first
      const newPart = part.replace(/-([a-zA-Z0-9])/g, function (_, match) {
        return match.toUpperCase();
      });

      if (typeof obj[newPart] === "undefined" && obj[part] === undefined) {
        throw new Error(`Could not find value for key ${keyParts.join(".")}`);
      } else if (obj[newPart] === undefined && obj[part] !== undefined) {
        obj = obj[part];
      } else {
        obj = obj[newPart];
      }
    }

    return obj as T;
  }

  public async getWithSecrets<T>(key: string): Promise<T> {
    let value = this.get<T>(key);

    const provider = this.normalizedValues.secrets?.provider;
    if (typeof provider === "string" && provider !== SecretsProviderType.None) {
      value = await this.processSecrets(value);
    }

    return value;
  }

  private async resolveSecretKey(secretKey: string): Promise<string> {
    const provider = await GetSecretsProvider(
      this.normalizedValues.secrets.provider
    );

    if (
      this.secretsToken === null ||
      this.secretsToken.expires.getTime() < Date.now() + 500
    ) {
      this.secretsToken = await provider.getAuthToken(this);
    }

    if (
      this.secretsCache[secretKey] === undefined ||
      this.secretsCache[secretKey].expires < new Date()
    ) {
      const secretValue = await provider.getSecret(
        this,
        this.secretsToken.value,
        secretKey
      );

      this.secretsCache[secretKey] = {
        value: secretValue,
        expires: new Date(
          Date.now() + this.get<number>("secrets.cache-duration-seconds") * 1000
        ),
      };
    }

    if (this.secretsCache[secretKey] === undefined) {
      throw new Error(`Secret ${secretKey} not found`);
    }

    return this.secretsCache[secretKey].value;
  }

  public async processSecrets<T>(v: T): Promise<T> {
    if (
      typeof this.normalizedValues.secrets?.provider === "undefined" ||
      (typeof this.normalizedValues.secrets?.provider === "string" &&
        this.normalizedValues.secrets.provider === SecretsProviderType.None)
    ) {
      return v;
    }

    if (typeof v === "string" && v.startsWith("secret|")) {
      const secretKey = v.slice(7);
      return (await this.resolveSecretKey(secretKey)) as T;
    } else if (typeof v === "string" && v.includes("(secret|")) {
      const embeddedSecretRegex = /\(secret\|([^)]+)\)/g;
      const matches = [...v.matchAll(embeddedSecretRegex)];
      let result: string = v;
      for (const match of matches) {
        const secretValue = await this.resolveSecretKey(match[1]);
        result = result.replace(match[0], secretValue);
      }
      return result as unknown as T;
    } else if (typeof v === "object" && v !== null) {
      if (Array.isArray(v)) {
        const newObjs: any[] = [];
        for (const value of v) {
          newObjs.push(await this.processSecrets(value));
        }
        return newObjs as T;
      } else {
        const newObj: any = {};
        for (const key of Object.keys(v)) {
          const value = (v as any)[key];
          newObj[key] = await this.processSecrets(value);
        }
        return newObj as T;
      }
    }

    return v;
  }

  public normalizeString(value: string, currentPath: string[]): string {
    let result = value;

    const variableRegex = /\$\{(?:env\|[a-zA-Z_0-9]+|[a-zA-Z\-_0-9./]+)\}/g;
    const regexResult = value.matchAll(variableRegex);
    for (const match of regexResult) {
      const key = match[0].slice(2, match[0].length - 1);

      if (key.startsWith("env|")) {
        const envKey = key.slice(4);
        let envValue = process.env[envKey] || "";

        // like config references, wrap embedded secrets in parentheses so
        // processSecrets can find them inside a larger string; a value that is
        // only the env reference stays `secret|name` for the whole-value path
        if (envValue.startsWith("secret|") && match[0] !== value) {
          envValue = `(${envValue})`;
        }

        result = result.replace(match[0], () => envValue);
        continue;
      }

      let keyToFetchValue: string;
      if (key.startsWith(".")) {
        keyToFetchValue = path
          .normalize(`${currentPath.join("/")}/${key}`)
          .replaceAll("\\", "/")
          .replaceAll("/", ".");
      } else {
        keyToFetchValue = key;
      }

      let obj = mergeWith({}, this.values, mergeWithCustomizer);

      const keyParts = keyToFetchValue.split(".");
      for (const part of keyParts) {
        // convert to camelCase first
        const newPart = part.replace(/-([a-zA-Z0-9])/g, function (_, match) {
          return match.toUpperCase();
        });

        if (typeof obj[newPart] === "undefined" && obj[part] === undefined) {
          throw new Error(`Could not find value for key ${keyParts.join(".")}`);
        } else if (obj[newPart] === undefined && obj[part] !== undefined) {
          obj = obj[part];
        } else {
          obj = obj[newPart];
        }
      }

      if (obj !== null) {
        if (typeof obj === "string") {
          if (obj.match(variableRegex) !== null) {
            obj = this.normalizeString(obj, keyParts.slice(0, -1));
          } else if (obj.startsWith("secret|")) {
            obj = `(${obj})`; // wrap secrets in parentheses to allow process secrets to replace them even when they are part of a larger string with variables
          }
        }

        result = result.replace(match[0], `${obj}`);
      }
    }

    return result;
  }

  public normalizeArray(arr: any[], currentPath: string[]): any[] {
    return arr.map((value) => {
      if (typeof value === "string") {
        return this.normalizeString(value, currentPath);
      } else if (typeof value === "object") {
        if (value === null) {
          return null;
        } else if (Array.isArray(value)) {
          return this.normalizeArray(value, currentPath);
        } else {
          return this.normalizeObject(value, currentPath);
        }
      }

      return value;
    });
  }

  public normalizeObject(obj: any, currentPath: string[]): any {
    if (typeof obj !== "object" || obj === null) {
      return obj;
    }

    const newObj = mergeWith({}, obj, mergeWithCustomizer);

    for (const property of Object.keys(newObj)) {
      const value = newObj[property];
      if (typeof value === "string") {
        newObj[property] = this.normalizeString(value, currentPath);
      } else if (typeof value === "object") {
        if (value === null) {
          newObj[property] = null;
        } else if (Array.isArray(value)) {
          newObj[property] = this.normalizeArray(value, currentPath);
        } else {
          newObj[property] = this.normalizeObject(value, [
            ...currentPath,
            property,
          ]);
        }
      }
    }

    return newObj;
  }

  public tryGet<T>(key: string): T | null {
    try {
      const value = this.get<T>(key);
      return value;
    } catch {
      return null;
    }
  }

  public getJson(): any {
    const values = mergeWith({}, this.normalizedValues, mergeWithCustomizer);

    return values;
  }

  public set<T>(key: string, value: T): void {
    const parts = key.split(".");
    this.setWithParts<T>(parts, value);
  }

  public setWithParts<T>(keyParts: string[], value: T): void {
    if (keyParts.length === 0) {
      throw new Error("Cannot use an empty key");
    }

    const obj: any = {};
    for (let i = 0; i < keyParts.length - 1; i++) {
      obj[keyParts[i]] = {};
    }

    obj[keyParts[keyParts.length - 1]] = value;

    mergeWith(this.customValues, obj, mergeWithCustomizer);
  }

  public async save(): Promise<void> {
    const fileContents = JSON.stringify(this.customValues, null, 2);
    await fs.promises.writeFile(this.configDir, fileContents, {
      encoding: "utf-8",
    });
  }
}
