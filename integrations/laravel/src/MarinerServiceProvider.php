<?php

declare(strict_types=1);

namespace Mariner\Laravel;

use Illuminate\Cookie\Middleware\EncryptCookies;
use Illuminate\Routing\Router;
use Illuminate\Support\ServiceProvider;
use Illuminate\View\Compilers\BladeCompiler;
use Mariner\Laravel\Http\Middleware\RenderIslands;

final class MarinerServiceProvider extends ServiceProvider
{
    /** Mariner's cookies: the canary seed and the override, read by the render service as the browser sent them */
    public const COOKIES = ['mariner_seed', 'mariner_release'];

    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/../config/mariner.php', 'mariner');

        // One page view per request (Octane included)
        $this->app->scoped(PageView::class);
        $this->app->scoped(Mariner::class);
        // Flushed to the client part by part; not under PHPUnit, so a test reads the whole streamed page
        $this->app->bind(StreamOutput::class, fn ($app): StreamOutput => new StreamOutput(!$app->runningUnitTests()));
    }

    public function boot(): void
    {
        if ($this->app->runningInConsole()) {
            $this->publishes(
                [__DIR__ . '/../config/mariner.php' => $this->app->configPath('mariner.php')],
                'mariner-config',
            );
        }

        $this->callAfterResolving('router', function (Router $router): void {
            $router->aliasMiddleware('mariner', RenderIslands::class);
        });
        $this->callAfterResolving('blade.compiler', function (BladeCompiler $blade): void {
            $blade->directive('mariner', fn (string $expression): string =>
                '<?php echo app(\\' . Mariner::class . '::class)->tag(' . $expression . '); ?>');
        });

        // The seed the service draws goes out as it gave it, and comes back readable to the service
        if (class_exists(EncryptCookies::class) && method_exists(EncryptCookies::class, 'except')) {
            EncryptCookies::except(self::COOKIES);
        }
    }
}
