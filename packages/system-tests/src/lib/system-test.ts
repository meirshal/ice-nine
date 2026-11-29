import { chromium, Browser, Page, LaunchOptions } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Thrown from within run() to signal a runtime conditional skip.
 * The test is marked as SKIPPED (not pass/fail) and no retry is attempted.
 */
export class SkipTestError extends Error {
  public readonly reason: string;
  constructor(reason: string) {
    super(`Test skipped: ${reason}`);
    this.name = 'SkipTestError';
    this.reason = reason;
  }
}

export interface SystemTestConfig {
  name: string;
  outputDir?: string;
  screenshotsDir?: string;
}

/**
 * Abstract base class for system tests.
 *
 * Provides browser lifecycle management, screenshot capture, error tracking,
 * and a structured execute/setup/run/teardown flow.
 *
 * Subclasses must implement the `run()` method with test logic.
 */
export abstract class SystemTest {
  protected config: SystemTestConfig;
  protected browser: Browser | null = null;
  protected page: Page | null = null;
  protected currentStep: string | null = null;
  protected skipped: boolean = false;
  protected skipReason?: string;
  private isSharedBrowser: boolean = false;

  constructor(config: SystemTestConfig) {
    this.config = config;
    this.config.outputDir =
      this.config.outputDir || path.join(process.cwd(), 'output', this.config.name);
    this.config.screenshotsDir =
      this.config.screenshotsDir || path.join(this.config.outputDir, 'screenshots');

    // Ensure output directories exist
    if (!fs.existsSync(this.config.outputDir)) {
      fs.mkdirSync(this.config.outputDir, { recursive: true });
    }
    if (!fs.existsSync(this.config.screenshotsDir)) {
      fs.mkdirSync(this.config.screenshotsDir, { recursive: true });
    }
  }

  protected async initBrowser(): Promise<void> {
    try {
      const wsEndpoint = process.env.BROWSER_WS_ENDPOINT;

      if (wsEndpoint) {
        // Connect to shared pre-auth browser
        this.browser = await chromium.connectOverCDP(wsEndpoint);
        this.isSharedBrowser = true;

        const contexts = this.browser.contexts();
        const context = contexts.length > 0 ? contexts[0] : await this.browser.newContext();
        this.page = await context.newPage();

        console.log(`Connected to shared browser at ${wsEndpoint}`);
      } else {
        // Launch own browser with incognito context
        const isDebian = this.isDebianOS();

        const launchOptions: LaunchOptions = {
          args: [
            '--no-sandbox',
            '--disable-dev-shm-usage',
            '--disable-gpu',
            '--disable-software-rasterizer',
          ],
        };

        if (isDebian) {
          launchOptions.executablePath = '/usr/bin/chromium';
        }

        this.browser = await chromium.launch(launchOptions);
        const incognitoContext = await this.browser.newContext();
        this.page = await incognitoContext.newPage();

        console.log(`Browser initialized (isDebian=${isDebian})`);
      }
    } catch (error) {
      console.error('Failed to initialize browser', error);
      throw error;
    }
  }

  private isDebianOS(): boolean {
    try {
      const osRelease = fs.readFileSync('/etc/os-release', 'utf8');
      return osRelease.includes('ID=debian');
    } catch {
      return false;
    }
  }

  protected async takeScreenshot(name: string): Promise<void> {
    if (!this.page) {
      console.warn(`Cannot take screenshot "${name}" - page is not initialized`);
      return;
    }

    try {
      if (this.page.isClosed()) {
        console.warn(`Cannot take screenshot "${name}" - page is closed`);
        return;
      }
      await this.page.screenshot({
        path: `${this.config.screenshotsDir}/${name}.png`,
      });
      console.log(`Screenshot saved: ${name}.png`);
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      console.warn(`Failed to take screenshot "${name}": ${errorMessage}`);
    }
  }

  protected async closeBrowser(): Promise<void> {
    if (this.browser) {
      if (this.isSharedBrowser) {
        if (this.page && !this.page.isClosed()) {
          await this.page.close();
        }
        await this.browser.close();
        console.log('Disconnected from shared browser');
      } else {
        await this.browser.close();
        console.log('Browser closed');
      }
      this.browser = null;
      this.page = null;
    }
  }

  public async setup(): Promise<void> {
    await this.initBrowser();
  }

  public async teardown(): Promise<void> {
    await this.closeBrowser();
  }

  /**
   * Determines if the test result indicates failure.
   * Subclasses can override this for custom failure detection logic.
   */
  protected isTestFailure(result: unknown): boolean {
    return (
      result === false ||
      (typeof result === 'object' && result !== null && (result as { success?: unknown }).success === false)
    );
  }

  public async execute(): Promise<unknown> {
    if (this.skipped) {
      const reason = this.skipReason || 'No reason provided';
      console.log(`Test ${this.config.name} skipped: ${reason}`);
      return;
    }

    try {
      console.log('Starting system test execution...');
      await this.setup();
      const result = await this.run();

      if (this.isTestFailure(result)) {
        console.error(`Test ${this.config.name} completed with failures`);
        await this.takeScreenshot('test-failure');
        throw new Error(`Test ${this.config.name} completed with failures`);
      }

      console.log('System test completed successfully');
      return result;
    } catch (error) {
      if (error instanceof SkipTestError) {
        console.log(`Test ${this.config.name} skipped: ${error.reason}`);
        return;
      }

      const wrappedError = this.wrapErrorWithStep(error);
      console.error('System test failed', wrappedError);
      await this.takeScreenshot('error');
      throw wrappedError;
    } finally {
      await this.teardown();
    }
  }

  protected async runStep<T>(stepName: string, fn: () => Promise<T>): Promise<T> {
    this.currentStep = stepName;
    try {
      return await fn();
    } catch (error) {
      throw this.wrapErrorWithStep(error);
    }
  }

  protected wrapErrorWithStep(error: unknown): Error {
    const stepPrefix = this.currentStep ? `[${this.currentStep}] ` : '';

    if (error instanceof Error) {
      if (stepPrefix && error.message.startsWith(stepPrefix)) {
        return error;
      }
      const wrapped = new Error(`${stepPrefix}${error.message}`);
      (wrapped as Error & { cause?: unknown }).cause = error;
      return wrapped;
    }

    return new Error(`${stepPrefix}${String(error)}`);
  }

  /** Implement test logic in subclasses. */
  protected abstract run(): Promise<unknown>;
}
