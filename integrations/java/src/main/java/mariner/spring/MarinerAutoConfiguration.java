package mariner.spring;

import mariner.spring.thymeleaf.MarinerDialect;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/**
 * Spring Boot's side: {@link MarinerPages} from {@code mariner.*}, the {@link MarinerFilter} in a servlet web app,
 * and the Thymeleaf dialect when Thymeleaf is there
 */
@AutoConfiguration
@EnableConfigurationProperties(MarinerProperties.class)
public class MarinerAutoConfiguration {

  @Bean
  @ConditionalOnMissingBean
  public MarinerPages marinerPages(MarinerProperties properties) {
    return new MarinerPages(properties.toConfig());
  }

  @Bean
  @ConditionalOnMissingBean
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(name = "jakarta.servlet.Filter")
  public MarinerFilter marinerFilter(MarinerPages pages) {
    return new MarinerFilter(pages);
  }

  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(name = "org.thymeleaf.dialect.IExpressionObjectDialect")
  static class Thymeleaf {

    @Bean
    @ConditionalOnMissingBean
    MarinerDialect marinerDialect() {
      return new MarinerDialect();
    }
  }
}
