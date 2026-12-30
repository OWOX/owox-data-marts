/* eslint-disable @typescript-eslint/no-explicit-any */
/* eslint-disable @typescript-eslint/no-unsafe-assignment */
import apiClient from '../app/api/apiClient.ts';
import { type AxiosError, type AxiosRequestConfig } from 'axios';

/**
 * Generic API Service for handling common HTTP operations
 */
export class ApiService {
  /**
   * Base URL for the API endpoints
   */
  private baseUrl: string;

  /**
   * Creates a new API service instance
   * @param baseUrl Base URL for API endpoints
   */
  constructor(baseUrl: string) {
    this.baseUrl = baseUrl;
  }

  /**
   * Performs a GET request
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param params URL parameters
   * @param config Additional axios config
   * @returns Promise with the response data
   */
  async get<T>(endpoint: string, params?: any, config?: AxiosRequestConfig): Promise<T> {
    const url = this.createUrl(endpoint);
    const response = await apiClient.get<T>(url, { ...config, params });
    return response.data;
  }

  /**
   * Gets the result of a finished trigger, and repeats the request once on a 503.
   * The server keeps the result until it returns it, so a short outage must not lose a finished run.
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param config Additional axios config
   * @returns Promise with the trigger result
   */
  protected async getTriggerResult<T>(endpoint: string, config?: AxiosRequestConfig): Promise<T> {
    try {
      return await this.get<T>(endpoint, undefined, config);
    } catch (error) {
      if ((error as AxiosError | undefined)?.response?.status !== 503) throw error;
      await new Promise(resolve => setTimeout(resolve, 1000));
      return this.get<T>(endpoint, undefined, config);
    }
  }

  /**
   * Performs a POST request
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param data Request payload
   * @param config Additional axios config
   * @returns Promise with the response data
   */
  async post<T>(endpoint: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const url = this.createUrl(endpoint);
    const response = await apiClient.post<T>(url, data, config);
    return response.data;
  }

  /**
   * Performs a PUT request
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param data Request payload
   * @param config Additional axios config
   * @returns Promise with the response data
   */
  async put<T>(endpoint: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const url = this.createUrl(endpoint);
    const response = await apiClient.put<T>(url, data, config);
    return response.data;
  }

  /**
   * Performs a PATCH request
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param data Request payload
   * @param config Additional axios config
   * @returns Promise with the response data
   */
  async patch<T>(endpoint: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const url = this.createUrl(endpoint);
    const response = await apiClient.patch<T>(url, data, config);
    return response.data;
  }

  /**
   * Performs a DELETE request
   * @param endpoint API endpoint (will be appended to baseUrl)
   * @param config Additional axios config
   * @returns Promise with the response data
   */
  async delete<T = void>(endpoint: string, config?: AxiosRequestConfig): Promise<T> {
    const url = this.createUrl(endpoint);
    const response = await apiClient.delete<T>(url, config);
    return response.data;
  }

  /**
   * Creates a full URL by appending the endpoint to the base URL
   * @param endpoint API endpoint
   * @returns Full URL
   */
  protected createUrl(endpoint: string): string {
    return this.baseUrl ? `${this.baseUrl}${endpoint}` : endpoint;
  }
}
