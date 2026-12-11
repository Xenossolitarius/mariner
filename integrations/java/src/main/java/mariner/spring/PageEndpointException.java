package mariner.spring;

/** The call failed: no URL, the network, the timeout, a status other than 200, an answer that is not one */
public class PageEndpointException extends Exception {

  public PageEndpointException(String message) {
    super(message);
  }
}
