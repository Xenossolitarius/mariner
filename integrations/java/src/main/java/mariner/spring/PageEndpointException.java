package mariner.spring;

import java.io.IOException;

/**
 * The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not a page (the JSON
 * form: not JSON of the right shape); or the answer broke off after its first part (what {@link PipedPage#writeTo}
 * throws then)
 */
public class PageEndpointException extends IOException {

  public PageEndpointException(String message) {
    super(message);
  }

  public PageEndpointException(String message, Throwable cause) {
    super(message, cause);
  }
}
