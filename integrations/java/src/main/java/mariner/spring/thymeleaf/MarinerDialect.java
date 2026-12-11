package mariner.spring.thymeleaf;

import java.util.Set;
import org.thymeleaf.context.IExpressionContext;
import org.thymeleaf.dialect.AbstractDialect;
import org.thymeleaf.dialect.IExpressionObjectDialect;
import org.thymeleaf.expression.IExpressionObjectFactory;

/**
 * The Thymeleaf dialect giving templates {@code #mariner}: {@code [(${#mariner.island('cart', {count: 2})})]} or
 * {@code <th:block th:utext="${#mariner.cargo('cart', cargo, nonce)}"/>} (unescaped output: the helpers escape)
 */
public class MarinerDialect extends AbstractDialect implements IExpressionObjectDialect {

  public static final String NAME = "mariner";

  public MarinerDialect() {
    super("Mariner");
  }

  @Override
  public IExpressionObjectFactory getExpressionObjectFactory() {
    return new IExpressionObjectFactory() {
      @Override
      public Set<String> getAllExpressionObjectNames() {
        return Set.of(NAME);
      }

      @Override
      public Object buildObject(IExpressionContext context, String expressionObjectName) {
        return NAME.equals(expressionObjectName) ? MarinerExpressions.INSTANCE : null;
      }

      @Override
      public boolean isCacheable(String expressionObjectName) {
        return true;
      }
    };
  }
}
